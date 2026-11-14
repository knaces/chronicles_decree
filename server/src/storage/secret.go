// Secret repo (secret table in App_Core.db). SQL only: the secrets
// package owns encryption; this layer stores opaque base64 blobs.
package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

// SecretRecord is one secret row. Secret is base64 ciphertext; Salt is
// the base64 GCM nonce (the spec's salt column is reused for it).
type SecretRecord struct {
	ID      int64
	Name    string
	Account string
	Secret  string
	Salt    string
}

// PutSecret upserts a secret by name.
func (m *Manager) PutSecret(ctx context.Context, name, account, secret, salt string) error {
	if _, err := m.core.ExecContext(ctx,
		`INSERT INTO secret (name, account, secret, salt) VALUES (?, ?, ?, ?)
		 ON CONFLICT (name) DO UPDATE SET account=excluded.account, secret=excluded.secret, salt=excluded.salt`,
		name, account, secret, salt,
	); err != nil {
		return fmt.Errorf("storage: put secret %q: %w", name, err)
	}
	return nil
}

// GetSecret returns one secret by name.
func (m *Manager) GetSecret(ctx context.Context, name string) (SecretRecord, error) {
	var r SecretRecord
	err := m.core.QueryRowContext(ctx,
		`SELECT id, name, account, secret, salt FROM secret WHERE name = ?`, name,
	).Scan(&r.ID, &r.Name, &r.Account, &r.Secret, &r.Salt)
	if errors.Is(err, sql.ErrNoRows) {
		return SecretRecord{}, fmt.Errorf("storage: secret %q: %w", name, ErrNotFound)
	}
	if err != nil {
		return SecretRecord{}, fmt.Errorf("storage: get secret %q: %w", name, err)
	}
	return r, nil
}

// ListSecretRecords returns all secrets ordered by name.
func (m *Manager) ListSecretRecords(ctx context.Context) ([]SecretRecord, error) {
	rows, err := m.core.QueryContext(ctx,
		`SELECT id, name, account, secret, salt FROM secret ORDER BY name`)
	if err != nil {
		return nil, fmt.Errorf("storage: list secrets: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := []SecretRecord{}
	for rows.Next() {
		var r SecretRecord
		if err := rows.Scan(&r.ID, &r.Name, &r.Account, &r.Secret, &r.Salt); err != nil {
			return nil, fmt.Errorf("storage: scan secret: %w", err)
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// DeleteSecret removes one secret by name.
func (m *Manager) DeleteSecret(ctx context.Context, name string) error {
	res, err := m.core.ExecContext(ctx, `DELETE FROM secret WHERE name = ?`, name)
	if err != nil {
		return fmt.Errorf("storage: delete secret %q: %w", name, err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return fmt.Errorf("storage: secret %q: %w", name, ErrNotFound)
	}
	return nil
}
