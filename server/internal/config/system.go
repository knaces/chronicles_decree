package config

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/storage"
)

// SystemPatchValidator validates the prospective system config override tree
// inside the patch transaction before any row is written. It receives the
// current and prospective override trees and the write tx so cross-aggregate
// invariants (for example auth mode switches) are atomic with the patch.
type SystemPatchValidator func(ctx context.Context, tx storage.Tx, current, prospective map[string]any) error

// PatchMeta carries request-scoped context for patch validators without
// coupling the config package to auth types. The HTTP edge attaches the
// authenticated actor and the optional single-mode admin selection before
// calling Patch; validators read it inside the transaction.
type PatchMeta struct {
	ActorID         string
	SingleAccountID string
}

type patchMetaKey struct{}

// WithPatchMeta attaches patch metadata to ctx for validators.
func WithPatchMeta(ctx context.Context, meta PatchMeta) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	return context.WithValue(ctx, patchMetaKey{}, meta)
}

// PatchMetaFromContext returns patch metadata attached by WithPatchMeta.
func PatchMetaFromContext(ctx context.Context) PatchMeta {
	if ctx == nil {
		return PatchMeta{}
	}
	meta, _ := ctx.Value(patchMetaKey{}).(PatchMeta)
	return meta
}

// SystemConfig is the single writer of system_config rows (system DB). Each
// leaf key is one row addressed by its dotted path, validated against the app
// catalog root schema.
type SystemConfig struct {
	db         *storage.DB
	clock      func() time.Time
	schema     defaults.Schema
	mu         sync.RWMutex
	validators []SystemPatchValidator
}

// AddPatchValidator registers a validator run inside every Patch transaction
// before rows are written. Nil validators are ignored.
func (s *SystemConfig) AddPatchValidator(fn SystemPatchValidator) {
	if s == nil || fn == nil {
		return
	}
	s.mu.Lock()
	s.validators = append(s.validators, fn)
	s.mu.Unlock()
}

func (s *SystemConfig) patchValidatorsSnapshot() []SystemPatchValidator {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if len(s.validators) == 0 {
		return nil
	}
	out := make([]SystemPatchValidator, len(s.validators))
	copy(out, s.validators)
	return out
}

// NewSystemConfig builds a system-config manager bound to the system-tier DB
// and the app catalog root schema.
func NewSystemConfig(db *storage.DB, clock func() time.Time, schema defaults.Schema) *SystemConfig {
	return &SystemConfig{db: db, clock: clock, schema: schema}
}

// GetAll returns the nested tree assembled from dotted key rows.
func (s *SystemConfig) GetAll(ctx context.Context) (map[string]any, error) {
	var out map[string]any
	err := s.db.Read(ctx, func(tx storage.Tx) error {
		tree, err := s.getAllTx(ctx, tx)
		if err != nil {
			return err
		}
		out = tree
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

func (s *SystemConfig) getAllTx(ctx context.Context, tx storage.Tx) (map[string]any, error) {
	rows, err := tx.Query(ctx, `SELECT key, value_json FROM system_config ORDER BY key`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	root := map[string]any{}
	for rows.Next() {
		var key, valueJSON string
		if err := rows.Scan(&key, &valueJSON); err != nil {
			return nil, err
		}
		var v any
		if err := json.Unmarshal([]byte(valueJSON), &v); err != nil {
			return nil, fmt.Errorf("config: decode system_config key %q: %w", key, err)
		}
		if err := setPathInPlace(root, key, v); err != nil {
			return nil, fmt.Errorf("config: system_config key %q: %w", key, err)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return root, nil
}

func setPathInPlace(m map[string]any, dotted string, v any) error {
	parts := strings.Split(dotted, ".")
	if !validPathParts(parts) {
		return fmt.Errorf("invalid key path")
	}
	cur := m
	for i := 0; i < len(parts)-1; i++ {
		seg := parts[i]
		existing, ok := cur[seg]
		if !ok {
			next := map[string]any{}
			cur[seg] = next
			cur = next
			continue
		}
		existingMap, ok := existing.(map[string]any)
		if !ok {
			return fmt.Errorf("conflicts with leaf value")
		}
		cur = existingMap
	}
	cur[parts[len(parts)-1]] = v
	return nil
}

// Revision returns the max revision across system_config rows (0 if empty).
func (s *SystemConfig) Revision(ctx context.Context) (int64, error) {
	var rev int64
	err := s.db.Read(ctx, func(tx storage.Tx) error {
		r, _, err := s.revisionTx(ctx, tx)
		if err != nil {
			return err
		}
		rev = r
		return nil
	})
	if err != nil {
		return 0, err
	}
	return rev, nil
}

func (s *SystemConfig) revisionTx(ctx context.Context, tx storage.Tx) (int64, int64, error) {
	var rev, updatedAt int64
	err := tx.QueryRow(ctx,
		`SELECT COALESCE(MAX(revision), 0), COALESCE(MAX(updated_at), 0) FROM system_config`,
	).Scan(&rev, &updatedAt)
	if err != nil {
		return 0, 0, err
	}
	return rev, updatedAt, nil
}

// Patch validates patch/clear against the app schema, writes per-key rows with
// revision = expectedRevision + 1, and checks the expected max revision in the
// same transaction. A mismatch returns an apperr conflict carrying the current
// snapshot.
func (s *SystemConfig) Patch(ctx context.Context, expectedRevision int64, patch map[string]any, clear []string) (ConfigSnapshot, error) {
	if err := s.schema.ValidatePatchKeys(patch); err != nil {
		return ConfigSnapshot{}, apperr.Validation("invalid system config patch", err.Error())
	}
	expanded, err := ExpandPatch(patch)
	if err != nil {
		return ConfigSnapshot{}, err
	}
	leaves := map[string]any{}
	flattenLeaves(expanded, "", leaves)

	var out ConfigSnapshot
	err = s.db.Write(ctx, func(tx storage.Tx) error {
		currRev, currUpdated, err := s.revisionTx(ctx, tx)
		if err != nil {
			return err
		}
		if currRev != expectedRevision {
			current, err := s.getAllTx(ctx, tx)
			if err != nil {
				return err
			}
			return apperr.Conflict("system config revision conflict", ConfigSnapshot{
				Values:    current,
				Revision:  currRev,
				UpdatedAt: currUpdated,
			})
		}
		currentTree, err := s.getAllTx(ctx, tx)
		if err != nil {
			return err
		}
		if err := validateClearPaths(s.schema, clear, currentTree); err != nil {
			return apperr.Validation("invalid system config patch", err.Error())
		}
		prospective := ApplyClear(Merge(currentTree, expanded), clear)
		for _, validate := range s.patchValidatorsSnapshot() {
			if verr := validate(ctx, tx, currentTree, prospective); verr != nil {
				if _, ok := apperr.From(verr); ok {
					return verr
				}
				return apperr.Internal(verr)
			}
		}
		now := s.clock().UnixMilli()
		newRev := expectedRevision + 1

		// Apply value sets first, then deletions (nil patch leaves and clears)
		// so clear wins over value.
		sets := make([]string, 0, len(leaves))
		deletes := make([]string, 0, len(leaves)+len(clear))
		for _, path := range sortedKeys(leaves) {
			if leaves[path] == nil {
				deletes = append(deletes, path)
				continue
			}
			sets = append(sets, path)
		}
		for _, path := range clear {
			if path != "" {
				deletes = append(deletes, path)
			}
		}

		changed := false
		for _, path := range sets {
			valueJSON, err := json.Marshal(leaves[path])
			if err != nil {
				return fmt.Errorf("config: encode system_config key %q: %w", path, err)
			}
			existingRev, exists, err := s.keyRevisionTx(ctx, tx, path)
			if err != nil {
				return err
			}
			if exists {
				if _, err := tx.Exec(ctx,
					`UPDATE system_config SET value_json = ?, updated_at = ?, revision = ? WHERE key = ? AND revision = ?`,
					string(valueJSON), now, newRev, path, existingRev,
				); err != nil {
					return err
				}
			} else {
				if _, err := tx.Exec(ctx,
					`INSERT INTO system_config (key, value_json, created_at, updated_at, revision) VALUES (?, ?, ?, ?, ?)`,
					path, string(valueJSON), now, now, newRev,
				); err != nil {
					return err
				}
			}
			changed = true
		}
		for _, path := range deletes {
			res, err := tx.Exec(ctx,
				`DELETE FROM system_config WHERE key = ? OR substr(key, 1, length(?) + 1) = ?`,
				path, path, path+".",
			)
			if err != nil {
				return err
			}
			n, err := res.RowsAffected()
			if err != nil {
				return err
			}
			if n > 0 {
				changed = true
			}
		}
		if changed {
			// Deletion-only or clear-wins patches may leave no row at newRev;
			// lift remaining stale rows so the snapshot revision still advances.
			var maxRev int64
			if err := tx.QueryRow(ctx, `SELECT COALESCE(MAX(revision), 0) FROM system_config`).Scan(&maxRev); err != nil {
				return err
			}
			if maxRev > 0 && maxRev < newRev {
				if _, err := tx.Exec(ctx,
					`UPDATE system_config SET revision = ? WHERE revision < ?`, newRev, newRev,
				); err != nil {
					return err
				}
			}
		}
		values, err := s.getAllTx(ctx, tx)
		if err != nil {
			return err
		}
		rev, updatedAt, err := s.revisionTx(ctx, tx)
		if err != nil {
			return err
		}
		out = ConfigSnapshot{Values: values, Revision: rev, UpdatedAt: updatedAt}
		return nil
	})
	if err != nil {
		return ConfigSnapshot{}, err
	}
	return out, nil
}

func (s *SystemConfig) keyRevisionTx(ctx context.Context, tx storage.Tx, key string) (int64, bool, error) {
	var rev int64
	err := tx.QueryRow(ctx, `SELECT revision FROM system_config WHERE key = ?`, key).Scan(&rev)
	if errors.Is(err, storage.ErrNoRows) {
		return 0, false, nil
	}
	if err != nil {
		return 0, false, err
	}
	return rev, true, nil
}

func flattenLeaves(m map[string]any, prefix string, out map[string]any) {
	for _, k := range sortedKeys(m) {
		v := m[k]
		path := k
		if prefix != "" {
			path = prefix + "." + k
		}
		if child, ok := v.(map[string]any); ok && v != nil {
			flattenLeaves(child, path, out)
			continue
		}
		out[path] = v
	}
}
