package storage

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

// APIRecord / ConnectionRecord: raw rows of the api/connection
// system. Config blobs are JSON; the api package owns their types.
// This layer does SQL only — no validation, no semantics.

// APIRecord is one api row.
type APIRecord struct {
	ID         int64
	Type       string // 'chat' | 'image'
	Connection string // base URL
	API        string // provider key
	Config     json.RawMessage
}

// ConnectionRecord is one connections row.
type ConnectionRecord struct {
	ID       int64
	Type     string // 'chat' | 'image'; equals parent APIRecord.Type
	Name     string
	Provider string // upstream router/aggregator
	APIID    int64
	Config   json.RawMessage
}

// CreateAPI inserts an api row.
func (m *Manager) CreateAPI(ctx context.Context, r APIRecord) (APIRecord, error) {
	res, err := m.core.ExecContext(ctx,
		`INSERT INTO api (type, connection, api, config) VALUES (?, ?, ?, ?)`,
		r.Type, r.Connection, r.API, rawOrNull(r.Config),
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
		`SELECT id, type, connection, api, config FROM api WHERE id = ?`, id,
	).Scan(&r.ID, &r.Type, &r.Connection, &r.API, &config)
	if errors.Is(err, sql.ErrNoRows) {
		return APIRecord{}, fmt.Errorf("storage: api %d: %w", id, ErrNotFound)
	}
	if err != nil {
		return APIRecord{}, fmt.Errorf("storage: get api %d: %w", id, err)
	}
	r.Config = json.RawMessage(config.String)
	return r, nil
}

// ListAPIs returns api rows, optionally filtered by type (” = all).
func (m *Manager) ListAPIs(ctx context.Context, apiType string) ([]APIRecord, error) {
	q := `SELECT id, type, connection, api, config FROM api`
	args := []any{}
	if apiType != "" {
		q += ` WHERE type = ?`
		args = append(args, apiType)
	}
	q += ` ORDER BY id`
	rows, err := m.core.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, fmt.Errorf("storage: list apis: %w", err)
	}
	defer func() { _ = rows.Close() }()
	apis := []APIRecord{}
	for rows.Next() {
		var r APIRecord
		var config sql.NullString
		if err := rows.Scan(&r.ID, &r.Type, &r.Connection, &r.API, &config); err != nil {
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
		`UPDATE api SET type=?, connection=?, api=?, config=? WHERE id=?`,
		r.Type, r.Connection, r.API, rawOrNull(r.Config), id,
	)
	if err != nil {
		return APIRecord{}, fmt.Errorf("storage: update api %d: %w", id, err)
	}
	return m.GetAPI(ctx, id)
}

// DeleteAPI removes an api row. Fails with ErrInUse while connections
// still reference it (guard in front of the schema's ON DELETE CASCADE).
func (m *Manager) DeleteAPI(ctx context.Context, id int64) error {
	var refs int
	if err := m.core.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM connections WHERE api_id = ?`, id,
	).Scan(&refs); err != nil {
		return fmt.Errorf("storage: api %d refcount: %w", id, err)
	}
	if refs > 0 {
		return fmt.Errorf("storage: api %d in use: %w", id, ErrInUse)
	}
	res, err := m.core.ExecContext(ctx, `DELETE FROM api WHERE id = ?`, id)
	if err != nil {
		return fmt.Errorf("storage: delete api %d: %w", id, err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return fmt.Errorf("storage: api %d: %w", id, ErrNotFound)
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
