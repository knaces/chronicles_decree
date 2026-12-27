package config

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/storage"
	vals "chronicles-decree/server/internal/values"
)

// Validator validates the prospective merged profile config values before a
// patch is committed. Values are a private copy; returning a typed
// *apperr.Error blocks the patch with that error.
type Validator func(ctx context.Context, values map[string]any) error

// ConfigSnapshot is the stored profile config aggregate at one revision.
type ConfigSnapshot struct {
	Values    map[string]any `json:"values"`
	Revision  int64          `json:"revision"`
	UpdatedAt int64          `json:"updated_at"`
}

// ProfileConfig is the single writer of profile.profile_config (one row id=1).
type ProfileConfig struct {
	db         *storage.DB
	clock      func() time.Time
	schema     defaults.Schema
	notify     func()
	mu         sync.RWMutex
	validators []Validator
}

// AddValidator registers a prospective-values validator run before every
// Patch commits. Nil validators are ignored; registration order is preserved.
func (p *ProfileConfig) AddValidator(fn Validator) {
	if p == nil || fn == nil {
		return
	}
	p.mu.Lock()
	p.validators = append(p.validators, fn)
	p.mu.Unlock()
}

func (p *ProfileConfig) validatorsSnapshot() []Validator {
	p.mu.RLock()
	defer p.mu.RUnlock()
	if len(p.validators) == 0 {
		return nil
	}
	out := make([]Validator, len(p.validators))
	copy(out, p.validators)
	return out
}

// NewProfileConfig builds a profile-config manager bound to a profile-tier DB
// and the profile catalog root schema.
func NewProfileConfig(db *storage.DB, clock func() time.Time, schema defaults.Schema) *ProfileConfig {
	return &ProfileConfig{db: db, clock: clock, schema: schema}
}

// SetNotifier installs a nil-safe post-commit change callback fired after a
// committed config write. Patch fires it itself; callers that commit through
// SaveTx inside their own transaction invoke PublishChange after commit.
func (p *ProfileConfig) SetNotifier(fn func()) { p.notify = fn }

// PublishChange invokes the post-commit change callback when set. It must run
// after the config write transaction has committed, never inside it.
func (p *ProfileConfig) PublishChange() {
	if p != nil && p.notify != nil {
		p.notify()
	}
}

// LoadTx reads the profile config aggregate inside tx. An absent row returns
// empty values, revision 0, and updated_at 0.
func (p *ProfileConfig) LoadTx(ctx context.Context, tx storage.Tx) (ConfigSnapshot, error) {
	var dataJSON string
	var revision, updatedAt int64
	err := tx.QueryRow(ctx,
		`SELECT data_json, revision, updated_at FROM profile_config WHERE id = 1`,
	).Scan(&dataJSON, &revision, &updatedAt)
	if errors.Is(err, storage.ErrNoRows) {
		return ConfigSnapshot{Values: map[string]any{}, Revision: 0, UpdatedAt: 0}, nil
	}
	if err != nil {
		return ConfigSnapshot{}, err
	}
	values := map[string]any{}
	if err := json.Unmarshal([]byte(dataJSON), &values); err != nil {
		return ConfigSnapshot{}, fmt.Errorf("config: decode profile_config: %w", err)
	}
	if values == nil {
		values = map[string]any{}
	}
	return ConfigSnapshot{Values: values, Revision: revision, UpdatedAt: updatedAt}, nil
}

// SaveTx writes values with CAS semantics inside tx. expectedRevision 0
// creates the row; a revision mismatch fails with an apperr conflict carrying
// the current snapshot.
func (p *ProfileConfig) SaveTx(ctx context.Context, tx storage.Tx, expectedRevision int64, values map[string]any) (ConfigSnapshot, error) {
	if values == nil {
		values = map[string]any{}
	}
	data, err := json.Marshal(values)
	if err != nil {
		return ConfigSnapshot{}, fmt.Errorf("config: encode profile_config: %w", err)
	}
	now := p.clock().UnixMilli()
	stored, err := decodeProfileValues(data)
	if err != nil {
		return ConfigSnapshot{}, err
	}
	if expectedRevision == 0 {
		_, err := tx.Exec(ctx,
			`INSERT INTO profile_config (id, data_json, revision, created_at, updated_at) VALUES (1, ?, 1, ?, ?)`,
			string(data), now, now,
		)
		if err != nil {
			if errors.Is(err, storage.ErrConstraint) {
				current, loadErr := p.LoadTx(ctx, tx)
				if loadErr != nil {
					return ConfigSnapshot{}, loadErr
				}
				return ConfigSnapshot{}, apperr.Conflict("profile config revision conflict", current)
			}
			return ConfigSnapshot{}, err
		}
		return ConfigSnapshot{Values: stored, Revision: 1, UpdatedAt: now}, nil
	}
	matched, err := storage.ExecCAS(ctx, tx,
		`UPDATE profile_config SET data_json = ?, revision = revision + 1, updated_at = ? WHERE id = 1 AND revision = ?`,
		string(data), now, expectedRevision,
	)
	if err != nil {
		return ConfigSnapshot{}, err
	}
	if !matched {
		current, loadErr := p.LoadTx(ctx, tx)
		if loadErr != nil {
			return ConfigSnapshot{}, loadErr
		}
		return ConfigSnapshot{}, apperr.Conflict("profile config revision conflict", current)
	}
	return ConfigSnapshot{Values: stored, Revision: expectedRevision + 1, UpdatedAt: now}, nil
}

func decodeProfileValues(data []byte) (map[string]any, error) {
	values := map[string]any{}
	if err := json.Unmarshal(data, &values); err != nil {
		return nil, fmt.Errorf("config: decode profile_config: %w", err)
	}
	if values == nil {
		values = map[string]any{}
	}
	return values, nil
}

// Get reads the current profile config snapshot.
func (p *ProfileConfig) Get(ctx context.Context) (ConfigSnapshot, error) {
	var snap ConfigSnapshot
	err := p.db.Read(ctx, func(tx storage.Tx) error {
		s, err := p.LoadTx(ctx, tx)
		if err != nil {
			return err
		}
		snap = s
		return nil
	})
	if err != nil {
		return ConfigSnapshot{}, err
	}
	return snap, nil
}

// ValidateStored rejects stored profile values containing unknown keys or
// wrong types. Stale keys remain removable through a clear patch because Patch
// loads raw stored values and accepts clear paths present in storage.
func (p *ProfileConfig) ValidateStored(values map[string]any) error {
	if len(values) == 0 {
		return nil
	}
	if err := p.schema.ValidatePatchKeys(values); err != nil {
		return apperr.Validation("invalid stored profile config", err.Error())
	}
	return nil
}

// Patch validates patch/clear against the profile schema, expands dotted keys,
// applies the sparse merge with clear winning, and saves with CAS in one write
// transaction. A clear path may also target a stale stored path that no longer
// exists in the schema so unknown keys can be removed.
func (p *ProfileConfig) Patch(ctx context.Context, expectedRevision int64, patch map[string]any, clear []string) (ConfigSnapshot, error) {
	if err := p.schema.ValidatePatchKeys(patch); err != nil {
		return ConfigSnapshot{}, apperr.Validation("invalid profile config patch", err.Error())
	}
	expanded, err := ExpandPatch(patch)
	if err != nil {
		return ConfigSnapshot{}, err
	}
	current, err := p.Get(ctx)
	if err != nil {
		return ConfigSnapshot{}, err
	}
	if err := validateClearPaths(p.schema, clear, current.Values); err != nil {
		return ConfigSnapshot{}, apperr.Validation("invalid profile config patch", err.Error())
	}
	if err := p.validate(ctx, ApplyClear(Merge(current.Values, expanded), clear)); err != nil {
		return ConfigSnapshot{}, err
	}
	var out ConfigSnapshot
	err = p.db.Write(ctx, func(tx storage.Tx) error {
		current, err := p.LoadTx(ctx, tx)
		if err != nil {
			return err
		}
		merged := Merge(current.Values, expanded)
		merged = ApplyClear(merged, clear)
		saved, err := p.SaveTx(ctx, tx, expectedRevision, merged)
		if err != nil {
			return err
		}
		out = saved
		return nil
	})
	if err != nil {
		return ConfigSnapshot{}, err
	}
	p.PublishChange()
	return out, nil
}

func (p *ProfileConfig) validate(ctx context.Context, prospective map[string]any) error {
	for _, validate := range p.validatorsSnapshot() {
		verr := validate(ctx, vals.CloneJSONMapNonNil(prospective))
		if verr == nil {
			continue
		}
		if _, ok := apperr.From(verr); ok {
			return verr
		}
		return apperr.Internal(verr)
	}
	return nil
}

// Replace puts values, a whole stored config, in place of the present one.
func (p *ProfileConfig) Replace(ctx context.Context, values map[string]any) error {
	if err := p.schema.ValidatePatchKeys(values); err != nil {
		return apperr.Validation("invalid profile config", err.Error())
	}
	if err := p.validate(ctx, values); err != nil {
		return err
	}
	err := p.db.Write(ctx, func(tx storage.Tx) error {
		current, err := p.LoadTx(ctx, tx)
		if err != nil {
			return err
		}
		_, err = p.SaveTx(ctx, tx, current.Revision, values)
		return err
	})
	if err != nil {
		return err
	}
	p.PublishChange()
	return nil
}
