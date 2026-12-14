// Package dblock coordinates the ETL writer and API edition inserts on MySQL.
package dblock

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"fmt"
	"sync"
	"time"
)

// ETL serializes publishers for the whole import. Edition inserts do not take it.
func ETL(ctx context.Context, conn *sql.Conn, timeoutSeconds int, busy error) (func() error, error) {
	return acquire(ctx, context.WithoutCancel(ctx), conn, "CONCAT('ode_etl:', DATABASE())", timeoutSeconds, busy)
}

var errEditionBusy = errors.New("timed out waiting for the daily edition lock")

// Edition serializes an API INSERT with the final alignment check and RENAME.
// Hash the schema name to stay within MySQL's 64-character lock-name limit.
func Edition(ctx context.Context, conn *sql.Conn) (func() error, error) {
	// API cleanup shares the request budget; a canceled session is discarded.
	return acquire(ctx, ctx, conn, "CONCAT('ode_day:', SHA1(DATABASE()))", 5, errEditionBusy)
}

func acquire(ctx, cleanupCtx context.Context, conn *sql.Conn, name string, timeoutSeconds int, busy error) (func() error, error) {
	var acquired sql.NullInt64
	if err := conn.QueryRowContext(ctx, "SELECT GET_LOCK("+name+", ?)", timeoutSeconds).Scan(&acquired); err != nil {
		// The server may have acquired the lock before the query failed.
		_ = conn.Raw(func(any) error { return driver.ErrBadConn })
		return nil, err
	}
	if acquired.Valid && acquired.Int64 == 0 {
		return nil, busy
	}
	if !acquired.Valid || acquired.Int64 != 1 {
		return nil, errors.New("could not acquire database lock")
	}
	release := sync.OnceValue(func() error {
		cleanup, cancel := context.WithTimeout(cleanupCtx, 30*time.Second)
		defer cancel()
		var released sql.NullInt64
		err := conn.QueryRowContext(cleanup, "SELECT RELEASE_LOCK("+name+")").Scan(&released)
		if err == nil && (!released.Valid || released.Int64 != 1) {
			err = errors.New("session does not own the database lock")
		}
		if err != nil {
			// Do not return a possibly still-locked session to the pool.
			_ = conn.Raw(func(any) error { return driver.ErrBadConn })
			return fmt.Errorf("could not release the database lock explicitly: %w", err)
		}
		return nil
	})
	if err := ctx.Err(); err != nil {
		return nil, errors.Join(err, release())
	}
	return release, nil
}
