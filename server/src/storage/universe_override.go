// Universe override repo (universe_override table in profile.db).
//
// The table is profile-scoped and keyed by universe name. It carries
// per-universe exceptions to profile defaults; connection data never goes
// into a shareable universe card.
package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
)

// UniverseOverrideRecord is one per-universe config blob.
type UniverseOverrideRecord struct {
	Universe  string
	Config    string
	CreatedAt int64
	UpdatedAt int64
}

// GetUniverseOverride returns the stored config (empty when absent).
func (m *Manager) GetUniverseOverride(ctx context.Context, universe string) (string, error) {
	universe = strings.TrimSpace(universe)
	if universe == "" {
		return "", nil
	}
	var cfg string
	err := m.core.QueryRowContext(ctx,
		`SELECT config FROM universe_override WHERE universe = ?`, universe).Scan(&cfg)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("storage: get universe override: %w", err)
	}
	return cfg, nil
}

// SetUniverseOverride upserts one universe config blob.
func (m *Manager) SetUniverseOverride(ctx context.Context, universe, config string) error {
	universe = strings.TrimSpace(universe)
	if universe == "" {
		return fmt.Errorf("storage: universe override needs a universe name")
	}
	if strings.TrimSpace(config) == "" {
		config = "{}"
	}
	now := time.Now().UnixMilli()
	_, err := m.core.ExecContext(ctx,
		`INSERT INTO universe_override (universe, config, created_at, updated_at)
		 VALUES (?, ?, ?, ?)
		 ON CONFLICT(universe) DO UPDATE SET config = excluded.config, updated_at = excluded.updated_at`,
		universe, config, now, now)
	if err != nil {
		return fmt.Errorf("storage: set universe override: %w", err)
	}
	return nil
}

// DeleteUniverseOverride removes one override row.
func (m *Manager) DeleteUniverseOverride(ctx context.Context, universe string) error {
	universe = strings.TrimSpace(universe)
	if universe == "" {
		return nil
	}
	if _, err := m.core.ExecContext(ctx,
		`DELETE FROM universe_override WHERE universe = ?`, universe); err != nil {
		return fmt.Errorf("storage: delete universe override: %w", err)
	}
	return nil
}

// ListUniverseOverrides returns every override row (ordered by name).
func (m *Manager) ListUniverseOverrides(ctx context.Context) ([]UniverseOverrideRecord, error) {
	rows, err := m.core.QueryContext(ctx,
		`SELECT universe, config, created_at, updated_at
		 FROM universe_override ORDER BY universe`)
	if err != nil {
		return nil, fmt.Errorf("storage: list universe overrides: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var out []UniverseOverrideRecord
	for rows.Next() {
		var rec UniverseOverrideRecord
		if err := rows.Scan(&rec.Universe, &rec.Config, &rec.CreatedAt, &rec.UpdatedAt); err != nil {
			return nil, fmt.Errorf("storage: scan universe override: %w", err)
		}
		out = append(out, rec)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("storage: list universe overrides: %w", err)
	}
	return out, nil
}
