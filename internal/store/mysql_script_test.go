package store

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"strings"
	"testing"

	"github.com/google/go-cmp/cmp"
)

type sqlStep struct {
	query string
	args  []driver.Value
	rows  *editionValueRows
	err   error
}

type scriptedConn struct {
	editionErrorConn
	t        *testing.T
	steps    []sqlStep
	pingErr  error
	closeErr error

	checkTransaction bool // Opt in to scripting the corpus pin and checking the transaction lifecycle.
	inTransaction    bool
	begins           int
	commits          int
	rollbacks        int
	beginErr         error
	commitErr        error
}

type scriptedConnector struct{ conn *scriptedConn }

func (c scriptedConnector) Connect(context.Context) (driver.Conn, error) { return c.conn, nil }
func (c scriptedConnector) Driver() driver.Driver                        { return c }
func (c scriptedConnector) Open(string) (driver.Conn, error)             { return c.conn, nil }

func scriptedMySQL(t *testing.T, steps ...sqlStep) *MySQL {
	t.Helper()
	return newScriptedMySQL(t, &scriptedConn{steps: steps})
}

func newScriptedMySQL(t *testing.T, conn *scriptedConn) *MySQL {
	t.Helper()
	conn.t = t
	s := &MySQL{db: sql.OpenDB(scriptedConnector{conn})}
	t.Cleanup(func() {
		if err := s.Close(); err != nil {
			t.Errorf("Close() = %v, want nil", err)
		}
		if len(conn.steps) != 0 {
			t.Errorf("unconsumed SQL operations = %d, want 0 (next: %s)", len(conn.steps), conn.steps[0].query)
		}
	})
	return s
}

func (c *scriptedConn) BeginTx(ctx context.Context, opts driver.TxOptions) (driver.Tx, error) {
	tx, err := c.editionErrorConn.BeginTx(ctx, opts)
	if err == nil && c.beginErr != nil {
		// Inject only after the options check, so it cannot mask a bad TxOptions.
		return nil, c.beginErr
	}
	if err != nil || !c.checkTransaction {
		return tx, err
	}
	if c.inTransaction {
		c.t.Error("started nested SQL transaction")
	}
	c.inTransaction = true
	c.begins++
	return scriptedTx{c}, nil
}

type scriptedTx struct{ conn *scriptedConn }

func (t scriptedTx) Commit() error {
	t.conn.inTransaction = false
	t.conn.commits++
	return t.conn.commitErr
}

func (t scriptedTx) Rollback() error {
	t.conn.inTransaction = false
	t.conn.rollbacks++
	return nil
}

func (c *scriptedConn) next(query string, named []driver.NamedValue) (sqlStep, bool) {
	if len(c.steps) == 0 {
		c.t.Errorf("unexpected SQL operation: %s (%v)", query, named)
		return sqlStep{}, false
	}
	step := c.steps[0]
	c.steps = c.steps[1:]
	if got := strings.Join(strings.Fields(query), " "); !strings.Contains(got, step.query) {
		c.t.Errorf("SQL = %q, want fragment %q", got, step.query)
	}
	var args []driver.Value
	for _, arg := range named {
		args = append(args, arg.Value)
	}
	if diff := cmp.Diff(step.args, args); diff != "" {
		c.t.Errorf("SQL arguments for %q differ (-want +got):\n%s", query, diff)
	}
	return step, true
}

func (c *scriptedConn) QueryContext(ctx context.Context, query string, named []driver.NamedValue) (driver.Rows, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if c.checkTransaction && !c.inTransaction {
		c.t.Errorf("SQL query ran outside the transaction: %s", query)
	}
	if !c.checkTransaction && query == "SELECT EXISTS(SELECT 1 FROM daily_quotes)" {
		return editionRows([]string{"exists"}, []driver.Value{int64(1)}), nil
	}
	step, ok := c.next(query, named)
	switch {
	case !ok:
		return nil, errors.New("unexpected SQL query")
	case step.err != nil:
		return nil, step.err
	case step.rows != nil:
		return step.rows, nil
	default:
		return nil, errors.New("missing scripted query rows")
	}
}

func (c *scriptedConn) ExecContext(_ context.Context, query string, named []driver.NamedValue) (driver.Result, error) {
	step, ok := c.next(query, named)
	if !ok {
		return nil, errors.New("unexpected SQL exec")
	}
	if step.err != nil {
		return nil, step.err
	}
	if step.rows != nil {
		return nil, errors.New("expected a query, got an exec")
	}
	return driver.RowsAffected(1), nil
}

func (c *scriptedConn) Ping(context.Context) error { return c.pingErr }
func (c *scriptedConn) Close() error               { return c.closeErr }

func sqlRows(query string, args []driver.Value, columns string, rows ...[]driver.Value) sqlStep {
	return sqlStep{query: query, args: args, rows: editionRows(strings.Fields(columns), rows...)}
}

func idRows(query string, args []driver.Value, ids ...driver.Value) sqlStep {
	rows := make([][]driver.Value, 0, len(ids))
	for _, id := range ids {
		rows = append(rows, []driver.Value{id})
	}
	return sqlRows(query, args, "id", rows...)
}

func rowsWithError(step sqlStep, err error) sqlStep {
	step.rows.endErr = err
	return step
}

const invalidID int64 = -1

// database/sql reports conversions as diagnostic text, not a wrapped strconv error.
var errScanConversion = errors.New("sql: Scan error on column")

func checkStoreError(t *testing.T, call string, got error, operation string, cause error) {
	t.Helper()
	if errors.Is(cause, errScanConversion) {
		inner := errors.Unwrap(got)
		if inner == nil || !strings.HasPrefix(got.Error(), operation+": ") || !strings.HasPrefix(inner.Error(), cause.Error()) || !strings.Contains(inner.Error(), "invalid syntax") {
			t.Errorf("%s error = %v, want %q wrapping a SQL conversion error", call, got, operation)
		}
		return
	}
	if got == nil || !errors.Is(got, cause) || !strings.HasPrefix(got.Error(), operation+": ") {
		t.Errorf("%s error = %v, want %q wrapping %v", call, got, operation, cause)
	}
}
