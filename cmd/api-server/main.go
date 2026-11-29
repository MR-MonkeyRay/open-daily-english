// The api-server command runs the stateless HTTP API service for Open Daily English.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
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

func main() {
	configPath := flag.String("config", defaultConfigPath(), "Path to YAML configuration file")
	showVersion := flag.Bool("version", false, "Print version information and exit")
	flag.Parse()
	if *showVersion {
		fmt.Println(version.Current().String())
		return
	}

	cfg, err := config.Load(*configPath)
	if err != nil {
		log.Fatalf("[api-server] load config: %v", err)
	}

	clk, err := clock.New(cfg.Server.Timezone)
	if err != nil {
		log.Fatalf("[api-server] initialize clock: %v", err)
	}

	db, err := store.NewMySQL(
		cfg.Database.FormatDSN(),
		cfg.Database.MaxOpenConns,
		cfg.Database.MaxIdleConns,
		cfg.Database.ConnMaxLifetime,
	)
	if err != nil {
		log.Fatalf("[api-server] initialize mysql: %v", err)
	}
	defer db.Close()

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	pingCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	if err := db.Ping(pingCtx); err != nil {
		cancel()
		log.Fatalf(
			"[api-server] database ping (%s:%d/%s): %v",
			cfg.Database.Host, cfg.Database.Port, cfg.Database.Name, err,
		)
	}
	cancel()

	mgr := store.NewReloader(db, clk, cfg.Lexicon.DailySecretSalt, cfg.Lexicon.ReloadPollInterval)
	if err := mgr.Init(ctx); err != nil {
		log.Fatalf("[api-server] load initial snapshot: %v", err)
	}
	mgr.Start(ctx)

	api := handler.New(db, mgr, clk, handler.Options{
		Salt:             cfg.Lexicon.DailySecretSalt,
		CORSAllowOrigin:  cfg.Security.CORSAllowOrigin,
		RateLimitEnabled: cfg.Security.RateLimit.Enabled,
		RateLimitRPS:     cfg.Security.RateLimit.RequestsPerSecond,
		RateLimitBurst:   cfg.Security.RateLimit.Burst,
	})

	srv := &http.Server{
		Addr:              cfg.Server.ListenAddr(),
		Handler:           api.Routes(),
		ReadHeaderTimeout: cfg.Server.ReadHeaderTimeout,
		ReadTimeout:       cfg.Server.ReadTimeout,
		WriteTimeout:      cfg.Server.WriteTimeout,
		IdleTimeout:       cfg.Server.IdleTimeout,
	}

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
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("[api-server] http server: %v", err)
		}
	}()

	<-ctx.Done()
	log.Println("[api-server] shutting down gracefully...")
	shutCtx, shutCancel := context.WithTimeout(context.Background(), cfg.Server.ShutdownTimeout)
	defer shutCancel()
	_ = srv.Shutdown(shutCtx)
}
