package storage

import "context"

// ExecCAS runs a conditional UPDATE/DELETE statement and reports whether it
// affected at least one row (for example, the guarded revision matched). It
// only wraps Exec plus RowsAffected; owners keep their own conflict details,
// current-payload reload, and NotFound branching.
func ExecCAS(ctx context.Context, tx Tx, query string, args ...any) (bool, error) {
	res, err := tx.Exec(ctx, query, args...)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	return n > 0, nil
}
