// Copyright 2026 Open Daily English Authors
// SPDX-License-Identifier: GPL-3.0-only

package publish

import (
	"context"
	"database/sql"
	"embed"
	"fmt"
	"strconv"
	"strings"

	"github.com/MR-MonkeyRay/open-daily-english/internal/etl/pystr"
)

//go:embed sql/schema.sql sql/migrations/*.sql
var sqlFiles embed.FS

// SQLFiles provides the embedded schema and migrations for the pipeline revision.
func SQLFiles() embed.FS { return sqlFiles }

func splitSQL(script string) []string {
	var statements, current []string
	for _, line := range pystr.SplitLines(script) {
		stripped := pystr.Strip(line)
		if stripped == "" || strings.HasPrefix(stripped, "--") {
			continue
		}
		current = append(current, line)
		if strings.HasSuffix(stripped, ";") {
			if stmt := pystr.Strip(strings.TrimRight(pystr.Strip(strings.Join(current, "\n")), ";")); stmt != "" {
				statements = append(statements, stmt)
			}
			current = current[:0]
		}
	}
	return statements
}

const maxInsertBytes = 1_024_000

type packetBudget struct {
	limit              int
	packetLimit        int
	noBackslashEscapes bool
}

func sessionBudget(ctx context.Context, conn *sql.Conn) (packetBudget, error) {
	var limit int
	var mode string
	err := conn.QueryRowContext(ctx, "SELECT @@SESSION.max_allowed_packet, @@SESSION.sql_mode").Scan(&limit, &mode)
	// The driver uses max_allowed_packet-1 and budgets another four bytes
	// when deciding whether to interpolate or fall back to preparing SQL.
	limit -= 5
	return packetBudget{min(maxInsertBytes, limit), limit, strings.Contains(mode, "NO_BACKSLASH_ESCAPES")}, err
}

// paramSize counts bytes of the text-protocol literals the driver will produce.
func paramSize(value any, noBackslashEscapes bool) int {
	switch v := value.(type) {
	case nil:
		return 4 // NULL
	case *string:
		if v == nil {
			return 4
		}
		return paramSize(*v, noBackslashEscapes)
	case string:
		n := len(v) + 2
		for i := range len(v) {
			switch v[i] {
			case '\'':
				n++
			case '\x00', '\n', '\r', '\x1a', '"', '\\':
				if !noBackslashEscapes {
					n++
				}
			}
		}
		return n
	case int:
		return len(strconv.Itoa(v))
	case int64:
		return len(strconv.FormatInt(v, 10))
	default:
		panic(fmt.Sprintf("unsupported batch SQL argument type %T", value))
	}
}

type batchSQL struct {
	prefix, tuple, suffix string
}

// each emits contiguous chunks without changing order or transaction boundaries.
func (stmt batchSQL) each(rows [][]any, budget packetBudget, run func(string, []any) error) error {
	fixed, tupleFixed := len(stmt.prefix)+len(stmt.suffix), len(stmt.tuple)-strings.Count(stmt.tuple, "?")
	for len(rows) != 0 {
		size, count := fixed, 0
		var args []any
		for _, row := range rows {
			n := tupleFixed
			for _, arg := range row {
				n += paramSize(arg, budget.noBackslashEscapes)
			}
			if count > 0 {
				n++ // comma between rows
			}
			// As in PyMySQL, a single row can exceed the soft batching
			// threshold, but it cannot exceed the server's packet limit.
			limit := budget.limit
			if count == 0 {
				limit = budget.packetLimit
			}
			if n > limit-size {
				break
			}
			size += n
			count++
			args = append(args, row...)
		}
		if count == 0 {
			return fmt.Errorf("one SQL row exceeds the %d-byte statement limit", budget.packetLimit)
		}
		query := stmt.prefix + stmt.tuple + strings.Repeat(","+stmt.tuple, count-1) + stmt.suffix
		if err := run(query, args); err != nil {
			return err
		}
		rows = rows[count:]
	}
	return nil
}

func (stmt batchSQL) exec(ctx context.Context, tx *sql.Tx, rows [][]any, budget packetBudget) error {
	return stmt.each(rows, budget, func(query string, args []any) error {
		_, err := tx.ExecContext(ctx, query, args...)
		return err
	})
}

func placeholders(n int) string {
	return strings.Repeat("?,", n-1) + "?"
}
