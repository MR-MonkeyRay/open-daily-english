package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"testing"
	"time"
)

func TestReadCorpusLiveBlocksAtomicRename(t *testing.T) {
	port := os.Getenv("TEST_MYSQL_PORT")
	dbName := os.Getenv("TEST_MYSQL_DB")
	if port == "" || dbName != "ode_go_test" || os.Getenv("TEST_CORPUS_RENAME") != "1" {
		t.Skip("requires TEST_CORPUS_RENAME=1 and an empty disposable ode_go_test database")
	}
	rwDSN := fmt.Sprintf("ode_etl_rw:etl_pass_test@tcp(127.0.0.1:%s)/%s", port, dbName)
	roDSN := fmt.Sprintf("ode_api_ro:api_pass_test@tcp(127.0.0.1:%s)/%s", port, dbName)
	writer, err := sql.Open("mysql", rwDSN)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := writer.Close(); err != nil {
			t.Error(err)
		}
	})
	conn, err := writer.Conn(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := conn.Close(); err != nil {
			t.Error(err)
		}
	})
	reader, err := sql.Open("mysql", roDSN)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := reader.Close(); err != nil {
			t.Error(err)
		}
	})
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := conn.ExecContext(t.Context(), query, args...); err != nil {
			t.Fatal(err)
		}
	}
	// Refuse to replace tables left by another test in this disposable schema.
	exec("CREATE TABLE daily_quotes (id INT NOT NULL PRIMARY KEY) ENGINE=InnoDB")
	const drop = "DROP TABLE IF EXISTS daily_quotes, daily_quotes_api_next, daily_quotes_api_prev, words_api_hydration, words_api_hydration_next, words_api_hydration_prev"
	t.Cleanup(func() {
		if _, err := conn.ExecContext(context.Background(), drop); err != nil {
			t.Error(err)
		}
	})
	for _, query := range []string{
		"CREATE TABLE daily_quotes_api_next LIKE daily_quotes",
		"CREATE TABLE words_api_hydration (word VARCHAR(16)) ENGINE=InnoDB",
		"CREATE TABLE words_api_hydration_next LIKE words_api_hydration",
		"INSERT INTO daily_quotes VALUES (1)",
		"INSERT INTO daily_quotes_api_next VALUES (2)",
		"INSERT INTO words_api_hydration VALUES ('old')",
		"INSERT INTO words_api_hydration_next VALUES ('new')",
		"SET SESSION lock_wait_timeout = 5",
	} {
		exec(query)
	}
	const rename = "RENAME TABLE words_api_hydration TO words_api_hydration_prev, words_api_hydration_next TO words_api_hydration, daily_quotes TO daily_quotes_api_prev, daily_quotes_api_next TO daily_quotes"

	var connectionID uint64
	if err := conn.QueryRowContext(t.Context(), "SELECT CONNECTION_ID()").Scan(&connectionID); err != nil {
		t.Fatal(err)
	}
	renameDone := make(chan error, 1)
	var renameStarted bool
	got, err := readCorpus(t.Context(), reader, func(tx *sql.Tx) (string, error) {
		renameStarted = true
		go func() {
			_, err := conn.ExecContext(t.Context(), rename)
			renameDone <- err
		}()
		deadline := time.Now().Add(2 * time.Second)
		for {
			var waiting bool
			if err := writer.QueryRowContext(t.Context(), "SELECT EXISTS(SELECT 1 FROM information_schema.PROCESSLIST WHERE ID=? AND STATE='Waiting for table metadata lock')", connectionID).Scan(&waiting); err != nil {
				return "", err
			}
			if waiting {
				break
			}
			if time.Now().After(deadline) {
				return "", errors.New("rename did not wait for transaction metadata lock")
			}
			time.Sleep(10 * time.Millisecond)
		}
		readCtx, cancel := context.WithTimeout(t.Context(), time.Second)
		defer cancel()
		var word string
		err := tx.QueryRowContext(readCtx, "SELECT word FROM words_api_hydration").Scan(&word)
		return word, err
	})
	if renameStarted {
		if err := <-renameDone; err != nil {
			t.Errorf("rename after transaction finished: %v", err)
		}
	}
	if err != nil || got != "old" {
		t.Fatalf("hydration during rename = %q, %v; want old data", got, err)
	}
	if err := reader.QueryRowContext(t.Context(), "SELECT word FROM words_api_hydration").Scan(&got); err != nil || got != "new" {
		t.Fatalf("hydration after rename = %q, %v; want new data", got, err)
	}
}
