// The api-server command runs the HTTP API service for Open Daily English.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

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

func run(ctx context.Context, args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("api-server", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	configPath := fs.String("config", defaultConfigPath(), "Path to YAML configuration file")
	showVersion := fs.Bool("version", false, "Print version information and exit")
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

	warnIfDefaultDailySecretSalt(cfg.Lexicon.DailySecretSalt)
	warnIfStatsMemoryOnly(cfg.Stats)

	clk, err := clock.New(cfg.Server.Timezone)
	if err != nil {
		return fmt.Errorf("initialize clock: %w", err)
	}

	db, err := store.NewMySQL(
		cfg.Database.FormatDSN(),
		cfg.Database.MaxOpenConns,
		cfg.Database.MaxIdleConns,
		cfg.Database.ConnMaxLifetime,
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

	mgr := store.NewReloader(db, clk, cfg.Lexicon.DailySecretSalt, cfg.Lexicon.ReloadPollInterval)
	if err := mgr.Init(ctx); err != nil {
		return fmt.Errorf("load initial snapshot: %w", err)
	}
	// Stop the reloader whenever run returns, not only when the caller cancels;
	// this deferred cancel runs before the database is closed.
	workerCtx, stopWorkers := context.WithCancel(ctx)
	defer stopWorkers()
	mgr.Start(workerCtx)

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
		Salt:                 cfg.Lexicon.DailySecretSalt,
		UsageStats:           stats,
		StatsRefreshInterval: cfg.Stats.RefreshInterval,
		CORSAllowOrigin:      cfg.Security.CORSAllowOrigin,
		TrustedProxyPrefixes: cfg.Security.TrustedProxyPrefixes,
		RateLimitEnabled:     cfg.Security.RateLimit.Enabled,
		RateLimitRPS:         cfg.Security.RateLimit.RequestsPerSecond,
		RateLimitBurst:       cfg.Security.RateLimit.Burst,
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
