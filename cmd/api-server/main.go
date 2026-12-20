// The api-server command runs the HTTP API service for Open Daily English.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/MR-MonkeyRay/open-daily-english/internal/bootstrap"
	"github.com/MR-MonkeyRay/open-daily-english/internal/clock"
	"github.com/MR-MonkeyRay/open-daily-english/internal/config"
	"github.com/MR-MonkeyRay/open-daily-english/internal/handler"
	"github.com/MR-MonkeyRay/open-daily-english/internal/store"
	"github.com/MR-MonkeyRay/open-daily-english/internal/usagestats"
	"github.com/MR-MonkeyRay/open-daily-english/internal/version"
)

func defaultConfigPath() string {
	candidates := []string{
		"/etc/open-daily-english/api.yaml",
		"deployments/configs/api.yaml",
	}
	for _, p := range candidates {
		if _, err := os.Stat(p); err == nil {
			return p
		}
	}
	return "deployments/configs/api.example.yaml"
}

func warnIfDefaultDailySecretSalt(salt string) {
	if salt == config.DefaultDailySecretSalt {
		slog.Warn("lexicon.daily_secret_salt uses the public default, so daily picks are predictable. Changing the salt changes picks for dates not yet stored in daily_editions; stored editions stay unchanged.")
	}
}

func warnIfStatsMemoryOnly(cfg config.StatsConfig) {
	if cfg.Enabled && cfg.DataFile == "" {
		slog.Warn("Usage statistics are enabled without stats.data_file; counts are memory-only and will be lost on restart. Set stats.data_file to enable persistence.")
	}
}

func warnIfNonLoopbackBind(cfg config.ServerConfig, rateLimitEnabled bool) {
	addr, err := netip.ParseAddr(cfg.Host)
	if strings.EqualFold(cfg.Host, "localhost") || err == nil && addr.Unmap().IsLoopback() {
		return
	}
	slog.Warn("API bind is not loopback: /metrics and all routes are reachable without the gateway",
		"listen_addr", cfg.ListenAddr(), "go_rate_limiter_enabled", rateLimitEnabled)
}

func run(ctx context.Context, args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("api-server", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	configPath := fs.String("config", defaultConfigPath(), "Path to YAML configuration file")
	showVersion := fs.Bool("version", false, "Print version information and exit")
	healthcheck := fs.Bool("healthcheck", false, "Check /readyz and exit")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			fs.SetOutput(stdout)
			fs.Usage()
			return nil
		}
		return fmt.Errorf("parse flags: %w", err)
	}
	if *showVersion {
		_, err := fmt.Fprintln(stdout, version.Current().String())
		return err
	}

	cfg, err := config.Load(*configPath)
	if err != nil {
		return fmt.Errorf("load config: %w", err)
	}
	if *healthcheck {
		return runHealthcheck(ctx, cfg)
	}

	warnIfDefaultDailySecretSalt(cfg.Lexicon.DailySecretSalt)
	warnIfStatsMemoryOnly(cfg.Stats)

	clk, err := clock.New(cfg.Server.Timezone)
	if err != nil {
		return fmt.Errorf("initialize clock: %w", err)
	}

	dbConfig, err := cfg.Database.MySQLConfig()
	if err != nil {
		return fmt.Errorf("configure mysql: %w", err)
	}
	db, err := store.NewConfiguredMySQL(
		dbConfig,
		cfg.Database.MaxOpenConns,
		cfg.Database.MaxIdleConns,
		cfg.Database.ConnMaxLifetime,
		store.WithRecoveryTimeout(cfg.Database.QueryTimeout),
	)
	if err != nil {
		return fmt.Errorf("initialize mysql: %w", err)
	}
	defer func() {
		if err := db.Close(); err != nil {
			slog.Error("Database close failed", "error", err)
		}
	}()

	pingCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	err = db.Ping(pingCtx)
	cancel()
	if err != nil {
		return fmt.Errorf(
			"database ping (%s:%d/%s): %w",
			cfg.Database.Host, cfg.Database.Port, cfg.Database.Name, err,
		)
	}

	etlExecutor := bootstrap.CommandExecutor{Stderr: os.Stderr}
	bootstrapResult, bootstrapErr := bootstrap.Prepare(ctx, cfg.Bootstrap, etlExecutor)
	if ctx.Err() != nil {
		return nil
	}

	mgr := store.NewReloader(db, clk, cfg.Lexicon.DailySecretSalt, cfg.Lexicon.ReloadPollInterval)
	if err := mgr.Init(ctx); err != nil {
		if errors.Is(bootstrapErr, bootstrap.ErrLockBusy) {
			return fmt.Errorf("load initial snapshot (ETL lock busy; wait for the running import, then restart the API): %w", err)
		}
		return fmt.Errorf("load initial snapshot (mount etl.yaml for automatic bootstrap or run ode-etl manually): %w", err)
	}
	if errors.Is(bootstrapErr, bootstrap.ErrLockBusy) {
		snap := mgr.Snapshot()
		if snap.Version == 0 || !snap.HasWords() || len(snap.Quotes) == 0 {
			return errors.New("no published dataset is ready and the ETL lock is busy; wait for the running import, then restart the API")
		}
	}
	// Inherit the signal context so the ETL child gets SIGINT as soon as
	// shutdown begins, while HTTP requests drain. Also stop workers on
	// other exits before closing the database.
	workerCtx, stopWorkers := context.WithCancel(ctx)
	var upstreamDone <-chan struct{}
	defer func() {
		stopWorkers()
		if upstreamDone != nil {
			// Outlast CommandExecutor's 15s cleanup window.
			select {
			case <-upstreamDone:
			case <-time.After(16 * time.Second):
				slog.Warn("Timed out waiting for background upstream import to stop")
			}
		}
	}()
	mgr.Start(workerCtx)
	if bootstrapResult.UpstreamPending || (errors.Is(bootstrapErr, bootstrap.ErrLockBusy) && cfg.Bootstrap.Mode != "seed") {
		upstreamDone = bootstrap.StartUpstream(workerCtx, cfg.Bootstrap, etlExecutor, mgr)
	}

	stats := usagestats.New(usagestats.Options{
		Enabled:              cfg.Stats.Enabled,
		Clock:                clk,
		DataFile:             cfg.Stats.DataFile,
		FlushInterval:        cfg.Stats.FlushInterval,
		RetentionDays:        cfg.Stats.RetentionDays,
		HourlyRetentionHours: cfg.Stats.HourlyRetentionHours,
	})
	go stats.RunFlusher(workerCtx)
	defer func() {
		// On the shutdown path, HTTP has drained before this runs. The DB
		// close is deferred earlier, so it runs after the final save attempt.
		stopWorkers()
		if err := flushUsageStats(stats.Flush, 3*time.Second); err != nil {
			slog.Warn("Final usage statistics flush failed", "error", err)
		}
	}()

	api := handler.New(db, mgr, clk, handler.Options{
		QueryTimeout:         cfg.Database.QueryTimeout,
		Salt:                 cfg.Lexicon.DailySecretSalt,
		UsageStats:           stats,
		StatsRefreshInterval: cfg.Stats.RefreshInterval,
		CORSAllowOrigin:      cfg.Security.CORSAllowOrigin,
		TrustedProxyPrefixes: cfg.Security.TrustedProxyPrefixes,
		RateLimitEnabled:     cfg.Security.RateLimit.Enabled,
		RateLimitRPS:         cfg.Security.RateLimit.RequestsPerSecond,
		RateLimitBurst:       cfg.Security.RateLimit.Burst,
		SEOBaseURL:           cfg.SEO.BaseURL,
		SEOShellURL:          cfg.SEO.ShellURL,
		SEOOGImageURL:        cfg.SEO.OGImageURL,
	})
	go api.RunStatsRefresher(workerCtx)

	srv := &http.Server{
		Addr:              cfg.Server.ListenAddr(),
		Handler:           api.Routes(),
		ReadHeaderTimeout: cfg.Server.ReadHeaderTimeout,
		ReadTimeout:       cfg.Server.ReadTimeout,
		WriteTimeout:      cfg.Server.WriteTimeout,
		IdleTimeout:       cfg.Server.IdleTimeout,
	}

	errCh := make(chan error, 1)
	verInfo := version.Current()
	go func() {
		slog.InfoContext(ctx, "Starting API server",
			"version", verInfo.Version,
			"commit", verInfo.GitCommit,
			"listen_addr", srv.Addr,
			"timezone", clk.TimezoneName(),
			"rate_limit", cfg.Security.RateLimit.Enabled,
			"reload_poll_interval", cfg.Lexicon.ReloadPollInterval.String(),
		)
		warnIfNonLoopbackBind(cfg.Server, cfg.Security.RateLimit.Enabled)
		if serveErr := srv.ListenAndServe(); !errors.Is(serveErr, http.ErrServerClosed) {
			errCh <- fmt.Errorf("http server: %w", serveErr)
		}
		close(errCh)
	}()

	select {
	case serveErr := <-errCh:
		return serveErr
	case <-ctx.Done():
		slog.Info("Shutting down API server")
		shutCtx, shutCancel := context.WithTimeout(context.Background(), cfg.Server.ShutdownTimeout)
		defer shutCancel()
		err := srv.Shutdown(shutCtx)
		if err != nil {
			// Drop connections still active at the deadline instead of leaving them open.
			_ = srv.Close()
		}
		return err
	}
}

func runHealthcheck(ctx context.Context, cfg config.Config) error {
	url := healthcheckURL(cfg.Server)
	checkCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(checkCtx, http.MethodGet, url, nil)
	if err != nil {
		return fmt.Errorf("create healthcheck request: %w", err)
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	defer transport.CloseIdleConnections()
	client := &http.Client{
		Transport: transport,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("GET %s: %w", url, err)
	}
	if resp.StatusCode != http.StatusOK {
		_ = resp.Body.Close()
		return fmt.Errorf("GET %s: status %s", url, resp.Status)
	}
	if err := resp.Body.Close(); err != nil {
		return fmt.Errorf("close GET %s response: %w", url, err)
	}
	return nil
}

func healthcheckURL(server config.ServerConfig) string {
	host := server.Host
	switch host {
	case "", "0.0.0.0":
		host = "127.0.0.1"
	case "::":
		host = "::1"
	}
	return "http://" + net.JoinHostPort(host, fmt.Sprint(server.Port)) + "/readyz"
}

// Bound process shutdown even if a filesystem syscall inside Flush stalls.
func flushUsageStats(flush func(context.Context) error, timeout time.Duration) error {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- flush(ctx) }()
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		return ctx.Err()
	}
}

func main() {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stderr, nil)))
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	if err := run(ctx, os.Args[1:], os.Stdout); err != nil {
		slog.Error("API server stopped", "error", err)
		os.Exit(1)
	}
}
