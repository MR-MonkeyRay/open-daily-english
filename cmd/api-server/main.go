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
	"github.com/MR-MonkeyRay/open-daily-english/internal/reloader"
	"github.com/MR-MonkeyRay/open-daily-english/internal/store"
	"github.com/MR-MonkeyRay/open-daily-english/internal/version"
)

func main() {
	showVersion := flag.Bool("version", false, "Print version information and exit")
	flag.Parse()
	if *showVersion {
		fmt.Println(version.Current().String())
		return
	}

	verInfo := version.Current()
	cfg := config.LoadFromEnv()
	clk := clock.NewHost()

	db, err := store.NewMySQL(cfg.FormatDSN(), cfg.DBMaxOpenConns, cfg.DBMaxIdleConns)
	if err != nil {
		log.Fatalf("[api-server] initialize mysql: %v", err)
	}
	defer db.Close()

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	pingCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	if err := db.Ping(pingCtx); err != nil {
		cancel()
		log.Fatalf("[api-server] database ping (%s:%d/%s): %v", cfg.DBHost, cfg.DBPort, cfg.DBName, err)
	}
	cancel()

	mgr := reloader.New(db, clk, cfg.DailySecretSalt, cfg.ReloadPollInterval)
	if err := mgr.Init(ctx); err != nil {
		log.Fatalf("[api-server] load initial snapshot: %v", err)
	}
	mgr.Start(ctx)

	api := handler.New(db, mgr, clk, cfg.DailySecretSalt, cfg.RateLimitRPS, cfg.RateLimitBurst)

	srv := &http.Server{
		Addr:              ":" + cfg.Port,
		Handler:           api.Routes(),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      15 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	go func() {
		log.Printf(
			"[api-server] version=%s commit=%s listening on :%s (host_tz=%s, reload_poll=%s)",
			verInfo.Version, verInfo.GitCommit, cfg.Port, clk.TimezoneName(), cfg.ReloadPollInterval,
		)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("[api-server] http server: %v", err)
		}
	}()

	<-ctx.Done()
	log.Println("[api-server] shutting down gracefully...")
	shutCtx, shutCancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer shutCancel()
	_ = srv.Shutdown(shutCtx)
}
