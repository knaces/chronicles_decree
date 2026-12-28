// Package seed owns seed units materialization into profile config:
// ApplyMissing, skip markers, reimport, profile reset, and leaf provenance.
package seed

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"sort"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/promptbook"
	"chronicles-decree/server/internal/quickreply"
	"chronicles-decree/server/internal/storage"
	vals "chronicles-decree/server/internal/values"
)

// Provenance is one shipped leaf's provenance status against current profile
// config. Status is seeded|edited|missing.
type Provenance struct {
	Unit          string `json:"unit"`
	Path          string `json:"path"`
	Status        string `json:"status"`
	SourceVersion string `json:"source_version"`
	LeafHash      string `json:"leaf_hash"`
	UpdatedAt     int64  `json:"updated_at"`
}

// ResetOptions are passed to registered reset hooks during ResetProfile.
// Deletion of credentials/connections is explicit opt-in: the zero value
// preserves API configs, connections, and secrets.
type ResetOptions struct {
	DropConnections bool
	DropSecrets     bool
}

// ResetHook clears one owner's profile content inside the profile reset
// transaction. Hooks only touch tables owned by their registering manager.
type ResetHook func(ctx context.Context, tx storage.Tx, opts ResetOptions) error

type resetHookEntry struct {
	name string
	fn   ResetHook
}

// Manager is the single writer of seed_provenance and seed_marker and the only
// component that requests seed patches through the profile-config manager.
type Manager struct {
	db           *storage.DB
	profile      *config.ProfileConfig
	defaults     *defaults.Manager
	promptbook   *promptbook.Manager
	quickReplies *quickreply.Manager
	clock        func() time.Time
	hooks        []resetHookEntry
}

// SetPromptbook wires the promptbook manager used by the promptbook seed unit.
// A nil manager disables promptbook seeding and provenance.
func (m *Manager) SetPromptbook(pb *promptbook.Manager) { m.promptbook = pb }

// RegisterResetHook adds a profile-content owner to ResetProfile. Hooks run in
// registration order inside the reset transaction before missing seeds are
// re-applied.
func (m *Manager) RegisterResetHook(name string, hook ResetHook) {
	if hook == nil {
		return
	}
	m.hooks = append(m.hooks, resetHookEntry{name: name, fn: hook})
}

// New builds a seed manager for a profile-tier DB.
func New(db *storage.DB, p *config.ProfileConfig, d *defaults.Manager, clock func() time.Time) *Manager {
	return &Manager{db: db, profile: p, defaults: d, clock: clock}
}

// CatalogHash returns the hash of the current shipped profile/scroll units.
func (m *Manager) CatalogHash() string {
	return m.defaults.CatalogHash()
}

type leaf struct {
	path  string
	value any
	// list is the path of the regex list a shipped rule belongs to.
	list string
}

type catalogLeaf struct {
	leaf
	unitID      string
	unitVersion string
}

type provRow struct {
	status    string
	version   string
	leafHash  string
	updatedAt int64
}

const promptbookUnitID = "promptbook"

const templatesUnitID = "templates"

// StarterChosen reports whether the user chose what the profile starts with.
// Any row of the unit counts: older profiles have one per shipped card instead.
func (m *Manager) StarterChosen(ctx context.Context) (bool, error) {
	found := false
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		return tx.QueryRow(ctx,
			`SELECT EXISTS (SELECT 1 FROM seed_provenance WHERE unit = ?)`, templatesUnitID,
		).Scan(&found)
	})
	return found, err
}

// MarkStarterChosenTx records the choice inside tx; a profile reset clears it.
func (m *Manager) MarkStarterChosenTx(ctx context.Context, tx storage.Tx) error {
	return m.upsertProvenanceTx(ctx, tx, templatesUnitID, templatesUnitID+".chosen",
		"seeded", "shipped", "", m.clock().UnixMilli())
}

type promptbookSeedPlan struct {
	seed     defaults.PromptbookSeed
	path     string
	prepared promptbook.PreparedEntry
}

func promptbookInputFromSeed(s defaults.PromptbookSeed) promptbook.Input {
	return promptbook.Input{
		Name: s.Name, Placement: s.Placement, Text: s.Text, Scope: s.Scope,
		CreatedBy: s.CreatedBy, Version: s.Version,
	}
}

func (m *Manager) promptbookUnitEnabled() bool {
	return m.promptbook != nil && m.defaults.PromptbookVersion() != ""
}

func (m *Manager) promptbookPlans() ([]promptbookSeedPlan, error) {
	if m.promptbook == nil {
		return nil, nil
	}
	seeds := m.defaults.PromptbookSeeds()
	if len(seeds) == 0 {
		return nil, nil
	}
	plans := make([]promptbookSeedPlan, 0, len(seeds))
	for _, s := range seeds {
		prepared, err := m.promptbook.PrepareImport(promptbookInputFromSeed(s))
		if err != nil {
			return nil, fmt.Errorf("seed: prepare promptbook seed %q: %w", s.ID, err)
		}
		plans = append(plans, promptbookSeedPlan{
			seed: s, path: promptbookUnitID + "." + s.ID, prepared: prepared,
		})
	}
	sort.Slice(plans, func(i, j int) bool { return plans[i].path < plans[j].path })
	return plans, nil
}

func (m *Manager) syncPromptbookProvenanceTx(ctx context.Context, tx storage.Tx, version string, plans []promptbookSeedPlan, entries []promptbook.Entry, now int64) error {
	if len(plans) == 0 {
		return nil
	}
	existing, err := m.loadUnitProvenanceTx(ctx, tx, promptbookUnitID)
	if err != nil {
		return err
	}
	byID := make(map[string]promptbook.Entry, len(entries))
	for _, entry := range entries {
		byID[entry.ID] = entry
	}
	for _, plan := range plans {
		status := "missing"
		if entry, ok := byID[plan.seed.ID]; ok {
			status = "edited"
			if entry.Fingerprint == plan.prepared.Fingerprint {
				status = "seeded"
			}
		}
		hash := plan.prepared.Fingerprint
		if old, ok := existing[plan.path]; ok {
			// Preserve the last-seed metadata of edited entries so outdated
			// source versions stay visible until the user reimports or resets.
			if status == "edited" {
				continue
			}
			if old.status == status && old.version == version && old.leafHash == hash {
				continue
			}
		}
		if err := m.upsertProvenanceTx(ctx, tx, promptbookUnitID, plan.path, status, version, hash, now); err != nil {
			return err
		}
	}
	return nil
}

func collectLeaves(values map[string]any, prefix string, out *[]leaf) {
	for _, k := range sortedKeys(values) {
		v := values[k]
		path := k
		if prefix != "" {
			path = prefix + "." + k
		}
		if nested, ok := v.(map[string]any); ok {
			collectLeaves(nested, path, out)
			continue
		}
		*out = append(*out, leaf{path: path, value: v})
	}
}

// storedLeaves lists what a profile without it is given.
func storedLeaves(u defaults.Unit) []leaf {
	var out []leaf
	collectLeaves(u.Values, u.ID, &out)
	return out
}

// unitLeaves lists what the user is told about and can restore one by one.
func unitLeaves(u defaults.Unit) []leaf {
	out := splitRules(storedLeaves(u))
	sort.Slice(out, func(i, j int) bool { return out[i].path < out[j].path })
	return out
}

// ApplyMissing writes only absent shipped leaves into profile config, one
// transaction per unit so config values and provenance commit together. It is
// idempotent and never overwrites edited values.
func (m *Manager) ApplyMissing(ctx context.Context) ([]string, error) {
	applied, err := m.startQuickReplies(ctx)
	if err != nil {
		return []string{}, err
	}
	applied = append([]string{}, applied...)
	for _, unit := range m.defaults.ProfileUnits() {
		unit := unit
		leaves := unitLeaves(unit)
		var unitApplied []string
		unitChanged := false
		err := m.db.Write(ctx, func(tx storage.Tx) error {
			snap, err := m.profile.LoadTx(ctx, tx)
			if err != nil {
				return err
			}
			values := vals.CloneJSONMapNonNil(snap.Values)
			changed := false
			for _, lf := range storedLeaves(unit) {
				if _, exists := config.GetPath(values, lf.path); exists {
					continue
				}
				updated, err := config.SetPath(values, lf.path, lf.value)
				if err != nil {
					return err
				}
				values = updated
				unitApplied = append(unitApplied, lf.path)
				changed = true
			}
			now := m.clock().UnixMilli()
			if err := m.syncUnitProvenanceTx(ctx, tx, unit, leaves, values, now, false); err != nil {
				return err
			}
			if changed {
				if _, err := m.profile.SaveTx(ctx, tx, snap.Revision, values); err != nil {
					return err
				}
			}
			unitChanged = changed
			return nil
		})
		if err != nil {
			return applied, err
		}
		if unitChanged {
			m.profile.PublishChange()
		}
		applied = append(applied, unitApplied...)
	}
	plans, err := m.promptbookPlans()
	if err != nil {
		return applied, err
	}
	if len(plans) > 0 {
		version := m.defaults.PromptbookVersion()
		var createdIDs []string
		var pbApplied []string
		err := m.db.Write(ctx, func(tx storage.Tx) error {
			createdIDs = createdIDs[:0]
			pbApplied = pbApplied[:0]
			stored, err := m.promptbook.ListTx(ctx, tx)
			if err != nil {
				return err
			}
			byID := make(map[string]promptbook.Entry, len(stored))
			byName := make(map[string]promptbook.Entry, len(stored))
			for _, entry := range stored {
				byID[entry.ID] = entry
				byName[entry.Name] = entry
			}
			for _, plan := range plans {
				if _, exists := byID[plan.seed.ID]; exists {
					continue
				}
				// A user entry already holding the shipped name under another id
				// wins: seeding stays non-destructive and provenance stays missing.
				if _, exists := byName[plan.prepared.Input.Name]; exists {
					continue
				}
				entry, err := m.promptbook.CreateWithIDTx(ctx, tx, plan.seed.ID, plan.prepared.Input)
				if err != nil {
					return err
				}
				byID[entry.ID] = entry
				byName[entry.Name] = entry
				createdIDs = append(createdIDs, entry.ID)
				pbApplied = append(pbApplied, plan.path)
			}
			current, err := m.promptbook.ListTx(ctx, tx)
			if err != nil {
				return err
			}
			now := m.clock().UnixMilli()
			return m.syncPromptbookProvenanceTx(ctx, tx, version, plans, current, now)
		})
		if err != nil {
			return applied, err
		}
		for _, id := range createdIDs {
			m.promptbook.PublishChange(id)
		}
		applied = append(applied, pbApplied...)
	}
	sort.Strings(applied)
	return applied, nil
}

func (m *Manager) loadUnitProvenanceTx(ctx context.Context, tx storage.Tx, unitID string) (map[string]provRow, error) {
	rows, err := tx.Query(ctx,
		`SELECT path, status, source_version, leaf_hash, updated_at FROM seed_provenance WHERE unit = ?`, unitID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]provRow{}
	for rows.Next() {
		var path string
		var row provRow
		if err := rows.Scan(&path, &row.status, &row.version, &row.leafHash, &row.updatedAt); err != nil {
			return nil, err
		}
		out[path] = row
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

func (m *Manager) syncUnitProvenanceTx(ctx context.Context, tx storage.Tx, unit defaults.Unit, leaves []leaf, values map[string]any, now int64, force bool) error {
	if len(leaves) == 0 {
		return nil
	}
	existing, err := m.loadUnitProvenanceTx(ctx, tx, unit.ID)
	if err != nil {
		return err
	}
	for _, lf := range leaves {
		status := "missing"
		if val, ok := lf.in(values); ok {
			status = "seeded"
			if lf.hash(val) != lf.hash(lf.value) {
				status = "edited"
			}
		}
		hash := lf.hash(lf.value)
		if old, ok := existing[lf.path]; ok && !force {
			// Preserve the last-seed metadata of edited leaves so outdated
			// source versions stay visible until the user reimports or resets.
			if status == "edited" {
				continue
			}
			if old.status == status && old.version == unit.Version && old.leafHash == hash {
				continue
			}
		}
		if err := m.upsertProvenanceTx(ctx, tx, unit.ID, lf.path, status, unit.Version, hash, now); err != nil {
			return err
		}
	}
	return nil
}

func (m *Manager) upsertProvenanceTx(ctx context.Context, tx storage.Tx, unitID, path, status, version, hash string, now int64) error {
	_, err := tx.Exec(ctx,
		`INSERT INTO seed_provenance (unit, path, status, source_version, leaf_hash, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?)
		 ON CONFLICT(unit, path) DO UPDATE SET
		   status = excluded.status,
		   source_version = excluded.source_version,
		   leaf_hash = excluded.leaf_hash,
		   updated_at = excluded.updated_at`,
		unitID, path, status, version, hash, now,
	)
	return err
}

// Skip records a skip marker for catalogHash after validating that it matches
// the current shipped catalog hash.
func (m *Manager) Skip(ctx context.Context, catalogHash string) error {
	if catalogHash != m.CatalogHash() {
		return apperr.Validation("catalog hash does not match current defaults", catalogHash)
	}
	now := m.clock().UnixMilli()
	return m.db.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx,
			`INSERT INTO seed_marker (catalog_hash, skipped_at) VALUES (?, ?)
			 ON CONFLICT(catalog_hash) DO UPDATE SET skipped_at = excluded.skipped_at`,
			catalogHash, now,
		)
		return err
	})
}

// Skipped reports whether a skip marker exists for catalogHash.
func (m *Manager) Skipped(ctx context.Context, catalogHash string) (bool, error) {
	found := false
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		var one int
		err := tx.QueryRow(ctx, `SELECT 1 FROM seed_marker WHERE catalog_hash = ?`, catalogHash).Scan(&one)
		if errors.Is(err, storage.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		found = true
		return nil
	})
	return found, err
}

// Reimport validates all unit/leaf ids first (unknown ids fail with a
// validation error and change nothing), then resets the selected units (whole
// section replacement, dropping profile-only keys but not the user's own regex
// rules) and leaves to shipped
// values with provenance marked seeded.
func (m *Manager) Reimport(ctx context.Context, units []string, leaves []string) ([]string, error) {
	unitByID := map[string]defaults.Unit{}
	leafByPath := map[string]catalogLeaf{}
	for _, u := range m.defaults.ProfileUnits() {
		unitByID[u.ID] = u
		for _, lf := range unitLeaves(u) {
			leafByPath[lf.path] = catalogLeaf{leaf: lf, unitID: u.ID, unitVersion: u.Version}
		}
	}
	plans, err := m.promptbookPlans()
	if err != nil {
		return nil, err
	}
	promptbookUnitKnown := m.promptbookUnitEnabled()
	promptbookPlanByPath := map[string]promptbookSeedPlan{}
	if promptbookUnitKnown {
		for _, plan := range plans {
			promptbookPlanByPath[plan.path] = plan
		}
	}
	selectedUnits := uniqueStrings(units)
	promptbookUnitSelected := false
	quickSeeds := m.quickReplySeeds()
	quickPicked := map[string]bool{}
	quickByPath := map[string]string{}
	for _, s := range quickSeeds {
		quickByPath[quickReplyPath(s.ID)] = s.ID
	}
	for _, id := range selectedUnits {
		if id == quickRepliesUnitID && len(quickSeeds) > 0 {
			for _, s := range quickSeeds {
				quickPicked[s.ID] = true
			}
			continue
		}
		if id == promptbookUnitID && promptbookUnitKnown {
			promptbookUnitSelected = true
			continue
		}
		if _, ok := unitByID[id]; !ok {
			return nil, apperr.Validation("unknown seed unit", id)
		}
	}
	selectedLeaves := uniqueStrings(leaves)
	promptbookLeaves := map[string]bool{}
	for _, path := range selectedLeaves {
		if _, ok := leafByPath[path]; ok {
			continue
		}
		if _, ok := promptbookPlanByPath[path]; ok && promptbookUnitKnown {
			promptbookLeaves[path] = true
			continue
		}
		if id, ok := quickByPath[path]; ok {
			quickPicked[id] = true
			continue
		}
		return nil, apperr.Validation("unknown seed leaf", path)
	}
	if len(selectedUnits) == 0 && len(selectedLeaves) == 0 {
		return []string{}, nil
	}
	configSelected := false
	for _, id := range selectedUnits {
		if _, ok := unitByID[id]; ok {
			configSelected = true
		}
	}
	for _, path := range selectedLeaves {
		if _, ok := leafByPath[path]; ok {
			configSelected = true
		}
	}
	pbPlans := []promptbookSeedPlan{}
	if promptbookUnitSelected || len(promptbookLeaves) > 0 {
		for _, plan := range plans {
			if promptbookUnitSelected || promptbookLeaves[plan.path] {
				pbPlans = append(pbPlans, plan)
			}
		}
	}
	quickPlans := slices.DeleteFunc(slices.Clone(quickSeeds), func(s defaults.QuickReplySeed) bool { return !quickPicked[s.ID] })
	version := m.defaults.PromptbookVersion()
	applied := []string{}
	var restoredIDs []string
	err = m.db.Write(ctx, func(tx storage.Tx) error {
		applied = applied[:0]
		restoredIDs = restoredIDs[:0]
		snap, err := m.profile.LoadTx(ctx, tx)
		if err != nil {
			return err
		}
		values := vals.CloneJSONMapNonNil(snap.Values)
		targets := map[string]catalogLeaf{}
		for _, id := range selectedUnits {
			u, ok := unitByID[id]
			if !ok {
				continue
			}
			updated, err := restoreUnit(values, u)
			if err != nil {
				return err
			}
			values = updated
			for _, lf := range unitLeaves(u) {
				targets[lf.path] = catalogLeaf{leaf: lf, unitID: u.ID, unitVersion: u.Version}
			}
		}
		for _, path := range selectedLeaves {
			cl, ok := leafByPath[path]
			if !ok {
				continue
			}
			updated, err := cl.put(values)
			if err != nil {
				return err
			}
			values = updated
			targets[path] = cl
		}
		if len(pbPlans) > 0 {
			if err := m.restorePromptbookSeedsTx(ctx, tx, pbPlans, &restoredIDs, &applied); err != nil {
				return err
			}
		}
		now := m.clock().UnixMilli()
		if len(quickPlans) > 0 {
			if err := m.restoreQuickRepliesTx(ctx, tx, quickPlans, now); err != nil {
				return err
			}
			for _, s := range quickPlans {
				applied = append(applied, quickReplyPath(s.ID))
			}
		}
		targetPaths := sortedKeys(targets)
		for _, path := range targetPaths {
			cl := targets[path]
			hash := cl.hash(cl.value)
			if err := m.upsertProvenanceTx(ctx, tx, cl.unitID, path, "seeded", cl.unitVersion, hash, now); err != nil {
				return err
			}
		}
		for _, plan := range pbPlans {
			if err := m.upsertProvenanceTx(ctx, tx, promptbookUnitID, plan.path, "seeded", version, plan.prepared.Fingerprint, now); err != nil {
				return err
			}
		}
		if configSelected {
			if _, err := m.profile.SaveTx(ctx, tx, snap.Revision, values); err != nil {
				return err
			}
			applied = append(applied, targetPaths...)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	if configSelected {
		m.profile.PublishChange()
	}
	for _, id := range restoredIDs {
		m.promptbook.PublishChange(id)
	}
	for _, s := range quickPlans {
		m.quickReplies.PublishChange(s.ID)
	}
	sort.Strings(applied)
	return applied, nil
}

func (m *Manager) restorePromptbookSeedsTx(ctx context.Context, tx storage.Tx, plans []promptbookSeedPlan, restoredIDs, applied *[]string) error {
	stored, err := m.promptbook.ListTx(ctx, tx)
	if err != nil {
		return err
	}
	byID := make(map[string]promptbook.Entry, len(stored))
	byName := make(map[string]promptbook.Entry, len(stored))
	for _, entry := range stored {
		byID[entry.ID] = entry
		byName[entry.Name] = entry
	}
	// Reject every name collision before mutating rows.
	for _, plan := range plans {
		name := plan.prepared.Input.Name
		if other, ok := byName[name]; ok {
			if existing, exists := byID[plan.seed.ID]; !exists || other.ID != existing.ID {
				return apperr.Validation("promptbook seed name conflict", plan.path)
			}
		}
	}
	for _, plan := range plans {
		if existing, ok := byID[plan.seed.ID]; ok {
			updated, err := m.promptbook.ReplaceTx(ctx, tx, plan.seed.ID, existing.Revision, plan.prepared)
			if err != nil {
				return err
			}
			if existing.Name != updated.Name {
				delete(byName, existing.Name)
			}
			byID[updated.ID] = updated
			byName[updated.Name] = updated
		} else {
			created, err := m.promptbook.CreateWithIDTx(ctx, tx, plan.seed.ID, plan.prepared.Input)
			if err != nil {
				return err
			}
			byID[created.ID] = created
			byName[created.Name] = created
		}
		*restoredIDs = append(*restoredIDs, plan.seed.ID)
		*applied = append(*applied, plan.path)
	}
	return nil
}

// Provenance computes per-leaf statuses against current profile config for all
// shipped leaves: missing when absent, edited when present and different from
// the shipped leaf hash, seeded when equal.
func (m *Manager) Provenance(ctx context.Context) ([]Provenance, error) {
	snap, err := m.profile.Get(ctx)
	if err != nil {
		return nil, err
	}
	plans, err := m.promptbookPlans()
	if err != nil {
		return nil, err
	}
	stored := map[string]provRow{}
	var entries []promptbook.Entry
	quickSeeds := m.quickReplySeeds()
	var quickStored map[string]quickreply.QuickReply
	err = m.db.Read(ctx, func(tx storage.Tx) error {
		rows, err := tx.Query(ctx,
			`SELECT unit, path, status, source_version, leaf_hash, updated_at FROM seed_provenance`,
		)
		if err != nil {
			return err
		}
		for rows.Next() {
			var unitID, path string
			var row provRow
			if err := rows.Scan(&unitID, &path, &row.status, &row.version, &row.leafHash, &row.updatedAt); err != nil {
				rows.Close()
				return err
			}
			stored[unitID+"\x00"+path] = row
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return err
		}
		if err := rows.Close(); err != nil {
			return err
		}
		if len(plans) > 0 {
			entries, err = m.promptbook.ListTx(ctx, tx)
			if err != nil {
				return err
			}
		}
		if len(quickSeeds) > 0 {
			if quickStored, err = m.quickRepliesByIDTx(ctx, tx); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	out := []Provenance{}
	for _, u := range m.defaults.ProfileUnits() {
		for _, lf := range unitLeaves(u) {
			hash := lf.hash(lf.value)
			p := Provenance{
				Unit:          u.ID,
				Path:          lf.path,
				SourceVersion: u.Version,
				LeafHash:      hash,
			}
			if row, ok := stored[u.ID+"\x00"+lf.path]; ok {
				p.SourceVersion = row.version
				p.LeafHash = row.leafHash
				p.UpdatedAt = row.updatedAt
			}
			val, exists := lf.in(snap.Values)
			switch {
			case !exists:
				p.Status = "missing"
			case lf.hash(val) == hash:
				p.Status = "seeded"
			default:
				p.Status = "edited"
			}
			out = append(out, p)
		}
	}
	if len(plans) > 0 {
		version := m.defaults.PromptbookVersion()
		byID := make(map[string]promptbook.Entry, len(entries))
		for _, entry := range entries {
			byID[entry.ID] = entry
		}
		for _, plan := range plans {
			hash := plan.prepared.Fingerprint
			p := Provenance{
				Unit:          promptbookUnitID,
				Path:          plan.path,
				SourceVersion: version,
				LeafHash:      hash,
			}
			if row, ok := stored[promptbookUnitID+"\x00"+plan.path]; ok {
				p.SourceVersion = row.version
				p.LeafHash = row.leafHash
				p.UpdatedAt = row.updatedAt
			}
			entry, exists := byID[plan.seed.ID]
			switch {
			case !exists:
				p.Status = "missing"
			case entry.Fingerprint == plan.prepared.Fingerprint:
				p.Status = "seeded"
			default:
				p.Status = "edited"
			}
			out = append(out, p)
		}
	}
	for _, s := range quickSeeds {
		p := Provenance{
			Unit: quickRepliesUnitID, Path: quickReplyPath(s.ID), Status: quickReplyStatus(s, quickStored),
			SourceVersion: m.defaults.QuickReplies().Version, LeafHash: quickReplyHash(s),
		}
		if row, ok := stored[quickRepliesUnitID+"\x00"+p.Path]; ok {
			p.SourceVersion, p.LeafHash, p.UpdatedAt = row.version, row.leafHash, row.updatedAt
		}
		out = append(out, p)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Unit != out[j].Unit {
			return out[i].Unit < out[j].Unit
		}
		return out[i].Path < out[j].Path
	})
	return out, nil
}

// ResetProfile clears profile config, seed provenance, seed markers, and every
// registered content owner's profile rows, then re-applies missing seeds. It
// runs as transactional steps: one clear tx (including registered reset hooks)
// followed by ApplyMissing's per-unit txs.
//
// DropConnections/DropSecrets in opts explicitly opt in to clearing the
// provider/secret rows; the zero value preserves credentials, connections,
// and secrets.
func (m *Manager) ResetProfile(ctx context.Context, opts ResetOptions) error {
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		if _, err := tx.Exec(ctx, `DELETE FROM profile_config`); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM seed_provenance`); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM seed_marker`); err != nil {
			return err
		}
		for _, hook := range m.hooks {
			if err := hook.fn(ctx, tx, opts); err != nil {
				return fmt.Errorf("seed: reset hook %s: %w", hook.name, err)
			}
		}
		return nil
	})
	if err != nil {
		return fmt.Errorf("seed: reset profile: %w", err)
	}
	m.profile.PublishChange()
	if _, err := m.ApplyMissing(ctx); err != nil {
		return err
	}
	return nil
}

func uniqueStrings(in []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(in))
	for _, s := range in {
		if seen[s] {
			continue
		}
		seen[s] = true
		out = append(out, s)
	}
	return out
}

func sortedKeys[V any](m map[string]V) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}
