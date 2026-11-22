package storage

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
)

// ProfileDefaultsRecord is the imported base prompt snapshot for one profile.
// Config is a defaults.User-shaped JSON document; the domain package owns the
// shape.
type ProfileDefaultsRecord struct {
	Config        json.RawMessage
	OriginVersion string
	ImportedAt    int64
	UpdatedAt     int64
}

// GetProfileDefaults returns the profile prompt snapshot. A profile that has
// not been seeded returns ErrNotFound.
func (m *Manager) GetProfileDefaults(ctx context.Context) (ProfileDefaultsRecord, error) {
	var rec ProfileDefaultsRecord
	var config sql.NullString
	err := m.core.QueryRowContext(ctx,
		`SELECT config, origin_version, imported_at, updated_at
		 FROM profile_defaults WHERE id = 1`).Scan(
		&config, &rec.OriginVersion, &rec.ImportedAt, &rec.UpdatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return ProfileDefaultsRecord{}, fmt.Errorf("storage: profile defaults: %w", ErrNotFound)
	}
	if err != nil {
		return ProfileDefaultsRecord{}, fmt.Errorf("storage: get profile defaults: %w", err)
	}
	rec.Config = json.RawMessage(config.String)
	return rec, nil
}

// PutProfileDefaults upserts the profile prompt snapshot.
func (m *Manager) PutProfileDefaults(ctx context.Context, rec ProfileDefaultsRecord) error {
	if len(rec.Config) == 0 {
		rec.Config = json.RawMessage(`{}`)
	}
	_, err := m.core.ExecContext(ctx,
		`INSERT INTO profile_defaults (id, config, origin_version, imported_at, updated_at)
		 VALUES (1, ?, ?, ?, ?)
		 ON CONFLICT(id) DO UPDATE SET
		   config = excluded.config,
		   origin_version = excluded.origin_version,
		   imported_at = excluded.imported_at,
		   updated_at = excluded.updated_at`,
		string(rec.Config), rec.OriginVersion, rec.ImportedAt, rec.UpdatedAt,
	)
	if err != nil {
		return fmt.Errorf("storage: put profile defaults: %w", err)
	}
	return nil
}
