// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package publish

import (
	"context"
	"errors"
	"io"
	"net"
	"testing"
	"time"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/config"
)

func TestConnectTimesOutDuringServerGreeting(t *testing.T) {
	listener, err := net.ListenTCP("tcp4", &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = listener.Close() }()
	peerDone := make(chan error, 1)
	go func() {
		peer, err := listener.Accept()
		if err == nil {
			defer func() { _ = peer.Close() }()
			if err = peer.SetReadDeadline(time.Now().Add(4 * time.Second)); err == nil {
				// Never send the server greeting. Timeout must close the socket.
				_, err = peer.Read(make([]byte, 1))
			}
		}
		peerDone <- err
	}()

	db, err := Open(config.DatabaseSettings{Host: "127.0.0.1", Port: listener.Addr().(*net.TCPAddr).Port})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	conn, err := connect(t.Context(), db, 300*time.Millisecond)
	if conn != nil {
		_ = conn.Close()
	}
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("Connect = %v; want context deadline exceeded", err)
	}
	if err := <-peerDone; !errors.Is(err, io.EOF) {
		t.Fatalf("peer read = %v; want client to close stalled socket", err)
	}
}
