package storage

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

// APIRecord / ConnectionRecord: raw rows of the api/connection
// system. Config blobs are JSON; the api package owns their types.
// This layer does SQL only — no validation, no semantics.

// APIRecord is one api row: a provider account. It deliberately carries no
// connection type; type/model live on ConnectionRecord.
type APIRecord struct {
	ID         int64
	Name       string
	Connection string // base URL
	API        string // provider key
	Config     json.RawMessage
}

// ConnectionRecord is one connections row.
type ConnectionRecord struct {
	ID       int64
	Type     string // 'chat' | 'image' | 'multimodal' | 'image_textgen'
	Name     string
	Provider string // upstream router/aggregator
	APIID    int64
	Config   json.RawMessage
}

// CreateAPI inserts an api row.
func (m *Manager) CreateAPI(ctx context.Context, r APIRecord) (APIRecord, error) {
	res, err := m.core.ExecContext(ctx,
		`INSERT INTO api (name, connection, api, config) VALUES (?, ?, ?, ?)`,
		r.Name, r.Connection, r.API, rawOrNull(r.Config),
	)
	if err != nil {
		return APIRecord{}, fmt.Errorf("storage: create api: %w", err)
	}
	r.ID, err = res.LastInsertId()
	if err != nil {
		return APIRecord{}, fmt.Errorf("storage: create api id: %w", err)
	}
	return r, nil
}

// GetAPI returns one api row by id.
func (m *Manager) GetAPI(ctx context.Context, id int64) (APIRecord, error) {
	var r APIRecord
	var config sql.NullString
	err := m.core.QueryRowContext(ctx,
		`SELECT id, name, connection, api, config FROM api WHERE id = ?`, id,
	).Scan(&r.ID, &r.Name, &r.Connection, &r.API, &config)
	if errors.Is(err, sql.ErrNoRows) {
		return APIRecord{}, fmt.Errorf("storage: api %d: %w", id, ErrNotFound)
	}
	if err != nil {
		return APIRecord{}, fmt.Errorf("storage: get api %d: %w", id, err)
	}
	r.Config = json.RawMessage(config.String)
	return r, nil
}

// ListAPIs returns every api row in id order.
func (m *Manager) ListAPIs(ctx context.Context) ([]APIRecord, error) {
	rows, err := m.core.QueryContext(ctx,
		`SELECT id, name, connection, api, config FROM api ORDER BY id`)
	if err != nil {
		return nil, fmt.Errorf("storage: list apis: %w", err)
	}
	defer func() { _ = rows.Close() }()
	apis := []APIRecord{}
	for rows.Next() {
		var r APIRecord
		var config sql.NullString
		if err := rows.Scan(&r.ID, &r.Name, &r.Connection, &r.API, &config); err != nil {
			return nil, fmt.Errorf("storage: scan api: %w", err)
		}
		r.Config = json.RawMessage(config.String)
		apis = append(apis, r)
	}
	return apis, rows.Err()
}

// UpdateAPI overwrites an api row's mutable columns.
func (m *Manager) UpdateAPI(ctx context.Context, id int64, r APIRecord) (APIRecord, error) {
	_, err := m.core.ExecContext(ctx,
		`UPDATE api SET name=?, connection=?, api=?, config=? WHERE id=?`,
		r.Name, r.Connection, r.API, rawOrNull(r.Config), id,
	)
	if err != nil {
		return APIRecord{}, fmt.Errorf("storage: update api %d: %w", id, err)
	}
	return m.GetAPI(ctx, id)
}

// API delete retry policy. BEGIN IMMEDIATE already serializes the check and
// delete, so retries only cover a busy writer or a conditional miss observed
// through another handle. Three short attempts is ample for a single-writer
// SQLite setup; change these constants together if the policy ever needs to
// be tuned.
const (
	deleteAPIAttempts   = 3
	deleteAPIRetryDelay = 5 * time.Millisecond
)

// DeleteAPI removes an api row. Fails with ErrInUse while connections
// still reference it (guard in front of the schema's ON DELETE CASCADE).
// The refcount and the conditional delete share one write transaction; the
// conditional NOT EXISTS form verifies the guard atomically.
func (m *Manager) DeleteAPI(ctx context.Context, id int64) error {
	var lastErr error
	for attempt := 0; attempt < deleteAPIAttempts; attempt++ {
		err := m.deleteAPIOnce(ctx, id)
		if err == nil {
			return nil
		}
		if errors.Is(err, ErrInUse) || errors.Is(err, ErrNotFound) {
			return err
		}
		lastErr = err
		if attempt+1 < deleteAPIAttempts {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(deleteAPIRetryDelay):
			}
		}
	}
	return lastErr
}

// deleteAPIOnce runs the guarded delete in one transaction.
func (m *Manager) deleteAPIOnce(ctx context.Context, id int64) error {
	tx, err := beginWrite(ctx, m.core)
	if err != nil {
		return fmt.Errorf("storage: delete api %d begin: %w", id, err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op

	var refs int
	if err := tx.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM connections WHERE api_id = ?`, id,
	).Scan(&refs); err != nil {
		return fmt.Errorf("storage: api %d refcount: %w", id, err)
	}
	if refs > 0 {
		return fmt.Errorf("storage: api %d in use: %w", id, ErrInUse)
	}
	res, err := tx.ExecContext(ctx,
		`DELETE FROM api WHERE id = ? AND NOT EXISTS (
			SELECT 1 FROM connections WHERE api_id = ?)`, id, id)
	if err != nil {
		return fmt.Errorf("storage: delete api %d: %w", id, err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		var exists int
		if err := tx.QueryRowContext(ctx,
			`SELECT COUNT(*) FROM api WHERE id = ?`, id).Scan(&exists); err != nil {
			return fmt.Errorf("storage: delete api %d verify: %w", id, err)
		}
		if exists == 0 {
			return fmt.Errorf("storage: api %d: %w", id, ErrNotFound)
		}
		return fmt.Errorf("storage: api %d in use: %w", id, ErrInUse)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("storage: delete api %d commit: %w", id, err)
	}
	return nil
}

// CreateConnection inserts a connections row.
func (m *Manager) CreateConnection(ctx context.Context, r ConnectionRecord) (ConnectionRecord, error) {
	res, err := m.core.ExecContext(ctx,
		`INSERT INTO connections (type, name, provider, api_id, config) VALUES (?, ?, ?, ?, ?)`,
		r.Type, r.Name, r.Provider, r.APIID, rawOrNull(r.Config),
	)
	if err != nil {
		return ConnectionRecord{}, fmt.Errorf("storage: create connection: %w", err)
	}
	r.ID, err = res.LastInsertId()
	if err != nil {
		return ConnectionRecord{}, fmt.Errorf("storage: create connection id: %w", err)
	}
	return r, nil
}

// GetConnection returns one connections row by id.
func (m *Manager) GetConnection(ctx context.Context, id int64) (ConnectionRecord, error) {
	var r ConnectionRecord
	var config sql.NullString
	err := m.core.QueryRowContext(ctx,
		`SELECT id, type, name, provider, api_id, config FROM connections WHERE id = ?`, id,
	).Scan(&r.ID, &r.Type, &r.Name, &r.Provider, &r.APIID, &config)
	if errors.Is(err, sql.ErrNoRows) {
		return ConnectionRecord{}, fmt.Errorf("storage: connection %d: %w", id, ErrNotFound)
	}
	if err != nil {
		return ConnectionRecord{}, fmt.Errorf("storage: get connection %d: %w", id, err)
	}
	r.Config = json.RawMessage(config.String)
	return r, nil
}

// ListConnections returns connections rows, optionally filtered by type.
func (m *Manager) ListConnections(ctx context.Context, connType string) ([]ConnectionRecord, error) {
	q := `SELECT id, type, name, provider, api_id, config FROM connections`
	args := []any{}
	if connType != "" {
		q += ` WHERE type = ?`
		args = append(args, connType)
	}
	q += ` ORDER BY id`
	rows, err := m.core.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, fmt.Errorf("storage: list connections: %w", err)
	}
	defer func() { _ = rows.Close() }()
	conns := []ConnectionRecord{}
	for rows.Next() {
		var r ConnectionRecord
		var config sql.NullString
		if err := rows.Scan(&r.ID, &r.Type, &r.Name, &r.Provider, &r.APIID, &config); err != nil {
			return nil, fmt.Errorf("storage: scan connection: %w", err)
		}
		r.Config = json.RawMessage(config.String)
		conns = append(conns, r)
	}
	return conns, rows.Err()
}

// ListConnectionsByAPI returns the connections hanging off one api row.
func (m *Manager) ListConnectionsByAPI(ctx context.Context, apiID int64) ([]ConnectionRecord, error) {
	rows, err := m.core.QueryContext(ctx,
		`SELECT id, type, name, provider, api_id, config FROM connections
		 WHERE api_id = ? ORDER BY id`, apiID)
	if err != nil {
		return nil, fmt.Errorf("storage: list connections for api %d: %w", apiID, err)
	}
	defer func() { _ = rows.Close() }()
	conns := []ConnectionRecord{}
	for rows.Next() {
		var r ConnectionRecord
		var config sql.NullString
		if err := rows.Scan(&r.ID, &r.Type, &r.Name, &r.Provider, &r.APIID, &config); err != nil {
			return nil, fmt.Errorf("storage: scan connection: %w", err)
		}
		r.Config = json.RawMessage(config.String)
		conns = append(conns, r)
	}
	return conns, rows.Err()
}

// UpdateConnection overwrites a connections row's mutable columns.
func (m *Manager) UpdateConnection(ctx context.Context, id int64, r ConnectionRecord) (ConnectionRecord, error) {
	_, err := m.core.ExecContext(ctx,
		`UPDATE connections SET type=?, name=?, provider=?, api_id=?, config=? WHERE id=?`,
		r.Type, r.Name, r.Provider, r.APIID, rawOrNull(r.Config), id,
	)
	if err != nil {
		return ConnectionRecord{}, fmt.Errorf("storage: update connection %d: %w", id, err)
	}
	return m.GetConnection(ctx, id)
}

// DeleteConnection removes a connections row.
func (m *Manager) DeleteConnection(ctx context.Context, id int64) error {
	res, err := m.core.ExecContext(ctx, `DELETE FROM connections WHERE id = ?`, id)
	if err != nil {
		return fmt.Errorf("storage: delete connection %d: %w", id, err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return fmt.Errorf("storage: connection %d: %w", id, ErrNotFound)
	}
	return nil
}

// rawOrNull converts a JSON blob to an any for SQL (nil -> NULL).
func rawOrNull(b json.RawMessage) any {
	s := strings.TrimSpace(string(b))
	if s == "" || s == "null" {
		return nil
	}
	return s
}
