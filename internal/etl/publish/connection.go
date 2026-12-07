// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

// Package publish builds and atomically swaps MySQL corpus snapshots.
package publish

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"fmt"
	"net"
	"strconv"
	"sync"
	"time"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/config"
	"github.com/go-sql-driver/mysql"
)

const (
	cleanupTimeout         = 30 * time.Second
	connectionSetupTimeout = 30 * time.Second
)

// ErrLocked means another ETL run owns the database's advisory lock.
var ErrLocked = errors.New("another ETL run holds the lock")

// Open configures a connection pool for MySQL. Use one dedicated DB.Conn for
// the entire ETL run and close both the Conn and DB when the run ends.
func Open(settings config.DatabaseSettings) (*sql.DB, error) {
	cfg := mysql.NewConfig()
	cfg.Net, cfg.Addr = "tcp", net.JoinHostPort(settings.Host, strconv.Itoa(settings.Port))
	cfg.User, cfg.Passwd, cfg.DBName, cfg.TLS = settings.User, settings.Password, settings.Name, settings.TLS
	cfg.Params = map[string]string{"autocommit": "0"}
	cfg.InterpolateParams = true
	cfg.MaxAllowedPacket = 0 // Read each server's limit upon connecting.
	cfg.Timeout = 10 * time.Second
	if err := cfg.Apply(mysql.Charset("utf8mb4", "")); err != nil {
		return nil, err
	}
	connector, err := mysql.NewConnector(cfg)
	if err != nil {
		return nil, err
	}
	return sql.OpenDB(connector), nil
}

// Connect acquires the dedicated session and bounds all connection setup,
// including the server greeting, TLS, authentication and session statements.
func Connect(ctx context.Context, db *sql.DB) (*sql.Conn, error) {
	return connect(ctx, db, connectionSetupTimeout)
}

func connect(ctx context.Context, db *sql.DB, timeout time.Duration) (*sql.Conn, error) {
	setup, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	conn, err := db.Conn(setup)
	if err != nil {
		return nil, fmt.Errorf("connect to MySQL: %w", err)
	}
	if _, err := conn.ExecContext(setup, "SET SESSION lock_wait_timeout = 30"); err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("configure MySQL session: %w", err)
	}
	return conn, nil
}

// Lock acquires the ETL lock on conn. Defer the returned release function
// immediately, before migrating or publishing. Release is idempotent and uses
// its own timeout, so it also works when the run's context has been canceled.
func Lock(ctx context.Context, conn *sql.Conn, timeoutSeconds int) (func() error, error) {
	var acquired sql.NullInt64
	if err := conn.QueryRowContext(ctx, "SELECT GET_LOCK(CONCAT('ode_etl:', DATABASE()), ?)", timeoutSeconds).Scan(&acquired); err != nil {
		// The server may have acquired the lock before the query failed.
		_ = conn.Raw(func(any) error { return driver.ErrBadConn })
		return nil, err
	}
	if acquired.Valid && acquired.Int64 == 0 {
		return nil, ErrLocked
	}
	if !acquired.Valid || acquired.Int64 != 1 {
		return nil, errors.New("could not acquire the ETL database lock")
	}
	release := sync.OnceValue(func() error {
		cleanup, cancel := context.WithTimeout(context.Background(), cleanupTimeout)
		defer cancel()
		var released sql.NullInt64
		err := conn.QueryRowContext(cleanup, "SELECT RELEASE_LOCK(CONCAT('ode_etl:', DATABASE()))").Scan(&released)
		if err == nil && (!released.Valid || released.Int64 != 1) {
			err = errors.New("session does not own the ETL database lock")
		}
		if err != nil {
			// Do not return a possibly still-locked session to the pool.
			_ = conn.Raw(func(any) error { return driver.ErrBadConn })
			return fmt.Errorf("could not release the ETL lock explicitly: %w", err)
		}
		return nil
	})
	if err := ctx.Err(); err != nil {
		return nil, errors.Join(err, release())
	}
	return release, nil
}

// batch completes or rolls back the current DML batch before observing
// cancellation. Canceling a driver call would close the session, also releasing
// its advisory lock before staging cleanup could safely run.
func batch(ctx context.Context, conn *sql.Conn, work func(context.Context, *sql.Tx) error) (err error) {
	if err = ctx.Err(); err != nil {
		return err
	}
	sqlCtx := context.WithoutCancel(ctx)
	tx, err := conn.BeginTx(sqlCtx, nil)
	if err != nil {
		return err
	}
	defer func() {
		if rollback := tx.Rollback(); rollback != nil && !errors.Is(rollback, sql.ErrTxDone) {
			err = errors.Join(err, rollback)
		}
	}()
	if err = work(sqlCtx, tx); err != nil {
		return err
	}
	return tx.Commit()
}

func exists(ctx context.Context, tx *sql.Tx, query string) (bool, error) {
	var value int
	err := tx.QueryRowContext(ctx, query).Scan(&value)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return err == nil, err
}
