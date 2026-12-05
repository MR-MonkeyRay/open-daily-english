// The api-server command runs the stateless HTTP API service for Open Daily English.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/MR-MonkeyRay/open-daily-english/internal/clock"
	"github.com/MR-MonkeyRay/open-daily-english/internal/config"
	"github.com/MR-MonkeyRay/open-daily-english/internal/handler"
	"github.com/MR-MonkeyRay/open-daily-english/internal/store"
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
		log.Println("[api-server] WARNING: lexicon.daily_secret_salt uses the public default, so daily picks are predictable. Changing the salt changes picks for dates not yet stored in daily_editions; stored editions stay unchanged.")
	}
}

func run(ctx context.Context, args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("api-server", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	configPath := fs.String("config", defaultConfigPath(), "Path to YAML configuration file")
	showVersion := fs.Bool("version", false, "Print version information and exit")
	if err := fs.Parse(args); err != nil {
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
			log.Printf("[api-server] close database: %v", err)
		}
	}()

	pingCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	if err := db.Ping(pingCtx); err != nil {
		cancel()
		return fmt.Errorf(
			"database ping (%s:%d/%s): %w",
			cfg.Database.Host, cfg.Database.Port, cfg.Database.Name, err,
		)
	}
	cancel()

	mgr := store.NewReloader(db, clk, cfg.Lexicon.DailySecretSalt, cfg.Lexicon.ReloadPollInterval)
	if err := mgr.Init(ctx); err != nil {
		return fmt.Errorf("load initial snapshot: %w", err)
	}
	mgr.Start(ctx)

	api := handler.New(db, mgr, clk, handler.Options{
		Salt:                 cfg.Lexicon.DailySecretSalt,
		CORSAllowOrigin:      cfg.Security.CORSAllowOrigin,
		TrustedProxyPrefixes: cfg.Security.TrustedProxyPrefixes,
		RateLimitEnabled:     cfg.Security.RateLimit.Enabled,
		RateLimitRPS:         cfg.Security.RateLimit.RequestsPerSecond,
		RateLimitBurst:       cfg.Security.RateLimit.Burst,
	})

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
		log.Printf(
			"[api-server] version=%s commit=%s listening on %s (tz=%s, rate_limit=%v, reload_poll=%s)",
			verInfo.Version,
			verInfo.GitCommit,
			cfg.Server.ListenAddr(),
			clk.TimezoneName(),
			cfg.Security.RateLimit.Enabled,
			cfg.Lexicon.ReloadPollInterval,
		)
		if serveErr := srv.ListenAndServe(); serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
			errCh <- fmt.Errorf("http server: %w", serveErr)
		}
		close(errCh)
	}()

	select {
	case serveErr := <-errCh:
		if serveErr != nil {
			return serveErr
		}
		return nil
	case <-ctx.Done():
		log.Println("[api-server] shutting down gracefully...")
		shutCtx, shutCancel := context.WithTimeout(context.Background(), cfg.Server.ShutdownTimeout)
		defer shutCancel()
		return srv.Shutdown(shutCtx)
	}
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	if err := run(ctx, os.Args[1:], os.Stdout); err != nil {
		log.Fatalf("[api-server] %v", err)
	}
}
