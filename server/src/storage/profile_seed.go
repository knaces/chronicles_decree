package storage

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
)

// ProfileSeedRecord is the provenance for one seed unit whose value lives in
// user.config. The value itself is not duplicated here: user.config is the
// single profile store, and this row records what was written and when.
type ProfileSeedRecord struct {
	SeedID        string
	Kind          string
	Source        string
	SourceVersion string
	SeededHash    string
	// Fields maps a dotted leaf path to the hash of the value written at
	// seed time, so a per-field "edited" badge needs no per-leaf row.
	Fields    map[string]string
	Status    string
	SeededAt  int64
	UpdatedAt int64
}

// ListProfileSeeds returns every seed row for the profile, ordered by id.
func (m *Manager) ListProfileSeeds(ctx context.Context) ([]ProfileSeedRecord, error) {
	rows, err := m.core.QueryContext(ctx,
		`SELECT seed_id, kind, source, source_version, seeded_hash, fields, status, seeded_at, updated_at
		 FROM profile_seed ORDER BY seed_id`)
	if err != nil {
		return nil, fmt.Errorf("storage: list profile seeds: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var out []ProfileSeedRecord
	for rows.Next() {
		var rec ProfileSeedRecord
		var fields sql.NullString
		if err := rows.Scan(&rec.SeedID, &rec.Kind, &rec.Source, &rec.SourceVersion,
			&rec.SeededHash, &fields, &rec.Status, &rec.SeededAt, &rec.UpdatedAt); err != nil {
			return nil, fmt.Errorf("storage: scan profile seed: %w", err)
		}
		rec.Fields = map[string]string{}
		if fields.String != "" {
			if err := json.Unmarshal([]byte(fields.String), &rec.Fields); err != nil {
				// Provenance is metadata: a malformed map must not break the
				// profile, it just means every field reads as edited.
				rec.Fields = map[string]string{}
			}
		}
		out = append(out, rec)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("storage: list profile seeds: %w", err)
	}
	return out, nil
}

// PutProfileSeed upserts one seed provenance row.
func (m *Manager) PutProfileSeed(ctx context.Context, rec ProfileSeedRecord) error {
	fields := rec.Fields
	if fields == nil {
		fields = map[string]string{}
	}
	raw, err := json.Marshal(fields)
	if err != nil {
		return fmt.Errorf("storage: encode seed fields: %w", err)
	}
	if rec.Kind == "" {
		rec.Kind = "config"
	}
	if rec.Status == "" {
		rec.Status = "seeded"
	}
	_, err = m.core.ExecContext(ctx,
		`INSERT INTO profile_seed
		   (seed_id, kind, source, source_version, seeded_hash, fields, status, seeded_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT(seed_id) DO UPDATE SET
		   kind = excluded.kind,
		   source = excluded.source,
		   source_version = excluded.source_version,
		   seeded_hash = excluded.seeded_hash,
		   fields = excluded.fields,
		   status = excluded.status,
		   seeded_at = excluded.seeded_at,
		   updated_at = excluded.updated_at`,
		rec.SeedID, rec.Kind, rec.Source, rec.SourceVersion, rec.SeededHash,
		string(raw), rec.Status, rec.SeededAt, rec.UpdatedAt,
	)
	if err != nil {
		return fmt.Errorf("storage: put profile seed: %w", err)
	}
	return nil
}

// DeleteProfileSeeds removes seed provenance rows (whole-profile reset). The
// values themselves live in user.config and are cleared/reseeded by the caller.
func (m *Manager) DeleteProfileSeeds(ctx context.Context) error {
	if _, err := m.core.ExecContext(ctx, `DELETE FROM profile_seed`); err != nil {
		return fmt.Errorf("storage: delete profile seeds: %w", err)
	}
	return nil
}
