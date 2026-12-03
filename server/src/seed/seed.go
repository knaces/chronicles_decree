// Package seed materializes the shipped profile catalog into user.config and
// records provenance in profile_seed.
//
// Scope rule (Plan 1 C1): user.config is the single profile store. This package
// writes the origin values into it at profile creation and on a scoped
// reimport; it never reads the shipped file at request time, and it never
// duplicates a value in profile_seed (that table holds provenance only).
//
// Units are shape-driven: an object value merges key by key, a scalar value
// replaces. That keeps a new prompt or numeric field out of the merge code.
package seed

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/user"
)

// Mode selects how Apply treats an existing profile value.
type Mode int

const (
	// Missing writes only leaves the profile does not have yet. Used on open
	// so an upgrade never overwrites an edited value.
	Missing Mode = iota
	// All overwrites every leaf with the catalog value. Used on profile reset.
	All
)

// Unit is one seed unit: a config domain and its catalog value.
//
// Value is a struct/map for an object domain, or a scalar for a domain that
// holds one value (`db`, `party_prefix`, ...). Source points at the shipped
// origin for diff/display.
type Unit struct {
	ID      string
	Domain  string
	Source  string
	Value   any
	Version string
}

// FieldDiff is one leaf whose shipped value differs from the profile value.
// Diff is computed server-side so the browser never maps a seed id to a config
// path or resolves the shipped baseline itself.
type FieldDiff struct {
	Field   string `json:"field"`
	Shipped any    `json:"shipped"`
	Current any    `json:"current,omitempty"`
}

// Status is one unit's provenance as computed against the current profile.
type Status struct {
	ID            string      `json:"id"`
	Status        string      `json:"status"` // seeded | edited | missing | migrated
	Source        string      `json:"source"`
	SourceVersion string      `json:"source_version"`
	Outdated      bool        `json:"outdated"`
	EditedFields  []string    `json:"edited_fields,omitempty"`
	Diff          []FieldDiff `json:"diff,omitempty"`
}

// UpdateState is the catalog-level prompt decision for one shipped version.
// Prompt stays false when no unit is outdated or the profile already made a
// skip decision for this exact catalog version.
type UpdateState struct {
	CatalogVersion string   `json:"catalog_version"`
	SkippedVersion string   `json:"skipped_version,omitempty"`
	Outdated       []string `json:"outdated"`
	Prompt         bool     `json:"prompt"`
}

// Report is the outcome of a scoped reimport.
type Report struct {
	Updated   []string `json:"updated"`
	Unchanged []string `json:"unchanged"`
	Skipped   []string `json:"skipped"`
}

// ReimportRequest selects the units and leaves to reset. An empty Fields entry
// (or an empty slice for one unit) resets every leaf of that unit. Leaf paths
// are the same dotted keys reported in Status.Diff; a scalar unit accepts its
// domain name or "self".
type ReimportRequest struct {
	IDs    []string
	Fields map[string][]string
}

// skippedVersionKey is the profile config marker holding the catalog version
// the user chose not to reimport, mirroring the defaults_imported lifecycle
// marker. It is not a clearable domain: clearing it would resurrect an old
// prompt.
const skippedVersionKey = "seed_update_skipped"

// Service applies and reports the seed catalog for one profile.
type Service struct {
	defaults defaults.Defaults
	store    *storage.Manager
	users    *user.Manager
}

// New builds the service for an open profile.
func New(catalog defaults.Defaults, store *storage.Manager, users *user.Manager) *Service {
	return &Service{defaults: catalog, store: store, users: users}
}

// Units returns the catalog in stable id order.
func (s *Service) Units() []Unit {
	var units []Unit
	add := func(id, domain, source string, value any) {
		value = normalizeValue(value)
		units = append(units, Unit{
			ID:      id,
			Domain:  domain,
			Source:  source,
			Value:   value,
			Version: hashValue(unitLeaves(value)),
		})
	}
	catalogSource := func(id string) string { return "configs/profile.json#profile." + id }
	// A zero family means the catalog was not shipped (tests, a bare binary);
	// production startup rejects that. Prompt units are always present because
	// an empty prompt value is a legitimate "disabled" seed.
	if s.defaults.Profile.Generation.GlobalQueueMax != 0 {
		add("generation", "generation", catalogSource("generation"), s.defaults.Profile.Generation)
	}
	if s.defaults.Profile.History.MainTurns != 0 {
		add("history", "history", catalogSource("history"), s.defaults.Profile.History)
	}
	if s.defaults.Profile.Image.Width != 0 || s.defaults.Profile.Image.Height != 0 {
		add("image", "image", catalogSource("image"), s.defaults.Profile.Image)
	}
	if s.defaults.Profile.Party.ChainLimit != 0 {
		add("party", "party", catalogSource("party"), s.defaults.Profile.Party)
	}
	// Scroll is materialized so the engine reads one layer; a zero/absent
	// shipped block means the catalog was not loaded and the unit is skipped.
	if s.defaults.User.Scroll.TurnGrouping != "" {
		add("scroll", "scroll", "configs/scroll.json#user.scroll", s.defaults.User.Scroll)
	}
	// Browser compression knobs are a profile preference seeded from the app
	// file. The server-side block stays application config and is not seeded.
	if c := s.defaults.App.Compression; c.Model != "" {
		add("compressor", "compressor", "configs/app.json#app.compression", map[string]any{
			"enabled":      c.Enabled,
			"profile":      c.Profile,
			"rate":         c.Rate,
			"keepTurns":    c.KeepTurns,
			"minChars":     c.MinChars,
			"chunkSize":    c.ChunkSize,
			"chunkOverlap": c.ChunkOverlap,
			"model":        c.Model,
			"quantize":     c.Quantize,
		})
	}
	units = append(units, promptUnits(s.defaults.User)...)
	sort.Slice(units, func(i, j int) bool { return units[i].ID < units[j].ID })
	return units
}

// GuidedDefaults returns the shipped guided prompt set. Guide routes compare a
// stored profile scope to this value instead of an open-time profile snapshot.
func (s *Service) GuidedDefaults() defaults.GuidedDefaults {
	return s.defaults.User.Guided
}

// ApplyMissing seeds leaves the profile does not already have. It is safe to
// run on every open: a second run is a no-op.
func (s *Service) ApplyMissing(ctx context.Context) error {
	return s.apply(ctx, s.Units(), Missing, true)
}

// Reset re-seeds every leaf with the catalog value (profile reset).
func (s *Service) Reset(ctx context.Context) error {
	return s.apply(ctx, s.Units(), All, true)
}

// MigrateLegacySnapshot consumes the one-time `legacy_prompt_snapshot` key that
// the profile v20 migration moves out of the removed profile_defaults table.
// It fills only leaves the profile does not already have, then deletes the key.
func (s *Service) MigrateLegacySnapshot(ctx context.Context) error {
	profile, err := s.users.Get(ctx)
	if err != nil {
		return err
	}
	raw, ok := profile.Config["legacy_prompt_snapshot"]
	if !ok {
		return nil
	}
	encoded, err := json.Marshal(raw)
	if err != nil {
		return nil
	}
	var legacy defaults.User
	if err := json.Unmarshal(encoded, &legacy); err != nil {
		// A malformed snapshot is not worth failing the profile over: drop it.
		delete(profile.Config, "legacy_prompt_snapshot")
		_, err := s.users.Update(ctx, profile)
		return err
	}
	if err := s.applyUnits(ctx, profile, promptUnits(legacy), Missing, false); err != nil {
		return err
	}
	// Re-read: applyUnits patched the profile.
	profile, err = s.users.Get(ctx)
	if err != nil {
		return err
	}
	delete(profile.Config, "legacy_prompt_snapshot")
	if strings.TrimSpace(profile.Name) == "" {
		profile.Name = "User"
	}
	_, err = s.users.Update(ctx, profile)
	return err
}

// CatalogVersion hashes the shipped catalog's unit ids and versions, so any
// shipped text or value change produces a new version and a version bump with
// no seed change does not re-prompt.
func (s *Service) CatalogVersion() string {
	return catalogVersion(s.Units())
}

func catalogVersion(units []Unit) string {
	h := sha256.New()
	for _, unit := range units {
		h.Write([]byte(unit.ID))
		h.Write([]byte{0})
		h.Write([]byte(unit.Version))
		h.Write([]byte{0})
	}
	return hex.EncodeToString(h.Sum(nil))
}

// List reports every unit's provenance. A unit with no row is reported as
// missing rather than invented.
func (s *Service) List(ctx context.Context) ([]Status, error) {
	list, _, err := s.ListUpdate(ctx)
	return list, err
}

// ListUpdate reports provenance plus the catalog-level prompt decision in one
// profile and seed-row read.
func (s *Service) ListUpdate(ctx context.Context) ([]Status, UpdateState, error) {
	profile, err := s.users.Get(ctx)
	if err != nil {
		return nil, UpdateState{}, err
	}
	rows, err := s.store.ListProfileSeeds(ctx)
	if err != nil {
		return nil, UpdateState{}, err
	}
	byID := make(map[string]storage.ProfileSeedRecord, len(rows))
	for _, row := range rows {
		byID[row.SeedID] = row
	}
	units := s.Units()
	out := make([]Status, 0, len(units))
	for _, unit := range units {
		row, ok := byID[unit.ID]
		st := Status{
			ID:            unit.ID,
			Source:        unit.Source,
			SourceVersion: unit.Version,
			Status:        "missing",
		}
		if ok {
			st.SourceVersion = row.SourceVersion
			st.Outdated = row.SourceVersion != unit.Version
			current, _ := domainValue(profile, unit.Domain)
			st.EditedFields = editedFields(unit, current, row.Fields)
			if len(st.EditedFields) == 0 {
				st.Status = "seeded"
			} else {
				st.Status = "edited"
			}
			if row.Status == "migrated" && st.Status == "seeded" {
				st.Status = "migrated"
			}
			// A per-field reset needs the server-computed shipped baseline for
			// an edited leaf too, not only when the whole unit is outdated.
			if st.Outdated || len(st.EditedFields) > 0 {
				st.Diff = diffFields(unit, current)
			}
		}
		out = append(out, st)
	}
	return out, updateState(profile, units, out), nil
}

// updateState derives the prompt decision from the current provenance rows and
// the per-profile skip marker.
func updateState(profile user.Profile, units []Unit, list []Status) UpdateState {
	skipped, _ := profile.Config[skippedVersionKey].(string)
	state := UpdateState{
		CatalogVersion: catalogVersion(units),
		SkippedVersion: skipped,
		Outdated:       []string{},
	}
	for _, st := range list {
		if st.Outdated {
			state.Outdated = append(state.Outdated, st.ID)
		}
	}
	state.Prompt = len(state.Outdated) > 0 && skipped != state.CatalogVersion
	return state
}

// Skip records the profile's decision for the current catalog version and
// writes nothing else. With no outdated unit it leaves the marker unset so an
// unset skip record stays unset.
func (s *Service) Skip(ctx context.Context) ([]Status, UpdateState, error) {
	list, state, err := s.ListUpdate(ctx)
	if err != nil {
		return nil, UpdateState{}, err
	}
	if !state.Prompt {
		return list, state, nil
	}
	if _, err := s.users.Patch(ctx, user.ProfilePatch{Config: map[string]any{
		skippedVersionKey: state.CatalogVersion,
	}}); err != nil {
		return nil, UpdateState{}, err
	}
	state.SkippedVersion = state.CatalogVersion
	state.Prompt = false
	return list, state, nil
}

// Reimport applies the catalog to the selected units only. ids empty means
// every unit. accept=false reports what would change without writing.
func (s *Service) Reimport(ctx context.Context, ids []string, accept bool) (Report, error) {
	return s.ReimportFields(ctx, ReimportRequest{IDs: ids}, accept)
}

// ReimportFields applies the catalog to the selected units and leaves. An
// empty Fields entry for a unit resets every leaf of that unit. Leaf paths are
// validated against the unit before anything is read or written, so a typo
// cannot silently reset a sibling.
func (s *Service) ReimportFields(ctx context.Context, req ReimportRequest, accept bool) (Report, error) {
	units := s.Units()
	byUnit := make(map[string]Unit, len(units))
	for _, unit := range units {
		byUnit[unit.ID] = unit
	}
	selected := units
	if len(req.IDs) > 0 {
		selected = nil
		seen := make(map[string]bool, len(req.IDs))
		for _, id := range req.IDs {
			if _, ok := byUnit[id]; !ok {
				return Report{}, fmt.Errorf("%w: unknown seed id %q", apperr.ErrValidation, id)
			}
			if seen[id] {
				continue
			}
			seen[id] = true
			selected = append(selected, byUnit[id])
		}
	}
	selectedIDs := make(map[string]bool, len(selected))
	for _, unit := range selected {
		selectedIDs[unit.ID] = true
	}
	fields := make(map[string][]string, len(req.Fields))
	for id, list := range req.Fields {
		unit, ok := byUnit[id]
		if !ok {
			return Report{}, fmt.Errorf("%w: unknown seed id %q", apperr.ErrValidation, id)
		}
		if !selectedIDs[id] {
			return Report{}, fmt.Errorf("%w: fields for unselected seed %q", apperr.ErrValidation, id)
		}
		if len(list) == 0 {
			continue
		}
		leaves := unitLeaves(unit.Value)
		normalized := make([]string, 0, len(list))
		seen := make(map[string]bool, len(list))
		for _, field := range list {
			leaf, ok := unitFieldLeaf(unit, leaves, field)
			if !ok {
				return Report{}, fmt.Errorf("%w: unknown seed field %q for %q", apperr.ErrValidation, field, id)
			}
			if seen[leaf] {
				continue
			}
			seen[leaf] = true
			normalized = append(normalized, leaf)
		}
		fields[id] = normalized
	}
	profile, err := s.users.Get(ctx)
	if err != nil {
		return Report{}, err
	}
	rows, err := s.store.ListProfileSeeds(ctx)
	if err != nil {
		return Report{}, err
	}
	byID := make(map[string]storage.ProfileSeedRecord, len(rows))
	for _, row := range rows {
		byID[row.SeedID] = row
	}
	var report Report
	// Several units can share one domain (numeric image + image text). Pending
	// holds the value built so far so a later unit never drops an earlier one.
	pending := map[string]any{}
	patch := map[string]any{}
	// A selected object subtree replaces the stored subtree, including keys the
	// shipment omits. Profile config merges deeply, so the patch carries nulls
	// for stale leaves; the final domain value alone cannot express that.
	replacements := map[string][]string{}
	var records []storage.ProfileSeedRecord
	now := time.Now().Unix()
	for _, unit := range selected {
		current, has := domainValue(profile, unit.Domain)
		if built, ok := pending[unit.Domain]; ok {
			current, has = built, true
		}
		row, seeded := byID[unit.ID]
		if seeded && row.SourceVersion == unit.Version &&
			len(editedFields(unit, current, row.Fields)) == 0 {
			report.Unchanged = append(report.Unchanged, unit.ID)
			continue
		}
		if !accept {
			report.Skipped = append(report.Skipped, unit.ID)
			continue
		}
		next := mergeUnit(current, has, unit.Value, false)
		if len(fields[unit.ID]) > 0 {
			next = mergeUnitFields(current, has, unit.Value, fields[unit.ID])
		}
		for _, field := range fields[unit.ID] {
			if value, ok := pathValue(next, field); ok {
				if _, isObject := value.(map[string]any); isObject {
					replacements[unit.Domain] = appendUnique(replacements[unit.Domain], field)
				}
			}
		}
		pending[unit.Domain] = next
		patch[unit.Domain] = next
		records = append(records, recordForFields(unit, row, next, fields[unit.ID], now))
		report.Updated = append(report.Updated, unit.ID)
	}
	if len(patch) == 0 {
		return report, nil
	}
	for domain, fields := range replacements {
		original, _ := domainValue(profile, domain)
		patch[domain] = replaceSubtreeFields(original, patch[domain], fields)
	}
	if _, err := s.users.Patch(ctx, user.ProfilePatch{Config: patch}); err != nil {
		return report, err
	}
	for _, rec := range records {
		if err := s.store.PutProfileSeed(ctx, rec); err != nil {
			return report, err
		}
	}
	return report, nil
}

// apply writes the catalog into user.config and records provenance.
func (s *Service) apply(ctx context.Context, units []Unit, mode Mode, record bool) error {
	profile, err := s.users.Get(ctx)
	if err != nil {
		return err
	}
	return s.applyUnits(ctx, profile, units, mode, record)
}

// applyUnits is apply over an explicit profile and unit list, used by the
// legacy-snapshot conversion (no provenance rows for a migration).
func (s *Service) applyUnits(ctx context.Context, profile user.Profile, units []Unit, mode Mode, record bool) error {
	rows, err := s.store.ListProfileSeeds(ctx)
	if err != nil {
		return err
	}
	byID := make(map[string]storage.ProfileSeedRecord, len(rows))
	for _, row := range rows {
		byID[row.SeedID] = row
	}
	// Several units can share one domain (numeric image + image text). Pending
	// holds the value built so far so a later unit never drops an earlier one.
	pending := map[string]any{}
	patch := map[string]any{}
	now := time.Now().Unix()
	for _, unit := range units {
		row, hasRow := byID[unit.ID]
		if mode == Missing && hasRow && row.SourceVersion == unit.Version {
			// Nothing new shipped for this unit: an ordinary open is a no-op.
			continue
		}
		current, has := domainValue(profile, unit.Domain)
		originalHas := has
		if built, ok := pending[unit.Domain]; ok {
			current, has = built, true
		}
		next := mergeUnit(current, has, unit.Value, mode == Missing)
		pending[unit.Domain] = next
		if !sameValue(next, current) || !has {
			patch[unit.Domain] = next
		}
		if !record {
			continue
		}
		status := "seeded"
		if mode == Missing {
			if hasRow && row.Status != "" {
				// Keep the recorded state; a shipped-version bump must not
				// relabel an edited unit as freshly seeded.
				status = row.Status
			} else if originalHas && len(editedFields(unit, current, nil)) > 0 {
				// Keep-existing seeding on an upgrade: the profile already had
				// a value, so record it as migrated instead of claiming the
				// shipped text was written.
				status = "migrated"
			}
		}
		if err := s.store.PutProfileSeed(ctx, recordFor(unit, status, now)); err != nil {
			return err
		}
	}
	if len(patch) == 0 {
		return nil
	}
	_, err = s.users.Patch(ctx, user.ProfilePatch{Config: patch})
	return err
}

func recordFor(unit Unit, status string, now int64) storage.ProfileSeedRecord {
	return storage.ProfileSeedRecord{
		SeedID:        unit.ID,
		Kind:          "config",
		Source:        unit.Source,
		SourceVersion: unit.Version,
		SeededHash:    unit.Version,
		Fields:        leafHashes(unitLeaves(unit.Value)),
		Status:        status,
		SeededAt:      now,
		UpdatedAt:     now,
	}
}

// recordForFields builds provenance for a field-scoped reimport. Untouched
// leaves keep the hash recorded by the previous seed (or the shipped hash when
// the profile has no row yet). The unit stays outdated unless every leaf now
// matches the current catalog, so a partial reset cannot silence an update
// prompt for untouched old leaves.
func recordForFields(unit Unit, previous storage.ProfileSeedRecord, current any, fields []string, now int64) storage.ProfileSeedRecord {
	rec := recordFor(unit, "seeded", now)
	if len(fields) == 0 {
		return rec
	}
	shipped := leafHashes(unitLeaves(unit.Value))
	seeded := make(map[string]string, len(shipped))
	if previous.SeedID != "" {
		for leaf, hash := range previous.Fields {
			seeded[leaf] = hash
		}
	}
	for leaf, hash := range shipped {
		if _, ok := seeded[leaf]; !ok {
			seeded[leaf] = hash
		}
	}
	for _, leaf := range fields {
		if hash, ok := shipped[leaf]; ok {
			seeded[leaf] = hash
			continue
		}
		prefix := leaf + "."
		for candidate, hash := range shipped {
			if strings.HasPrefix(candidate, prefix) {
				seeded[candidate] = hash
			}
		}
	}
	rec.Fields = seeded
	if previous.SeedID != "" && !unitLeavesMatch(unit, current) {
		rec.SourceVersion = previous.SourceVersion
	}
	return rec
}

// unitFieldLeaf normalizes a caller field name to a unit path. It accepts a
// scalar/array leaf, an object subtree that contains shipped leaves (for
// example scroll.budget), or the domain name for a scalar unit. A subtree is
// reset by replacing that object with the shipped object.
func unitFieldLeaf(unit Unit, leaves map[string]any, field string) (string, bool) {
	if _, ok := leaves[field]; ok {
		return field, true
	}
	if _, ok := leaves["self"]; ok && field == unit.Domain {
		return "self", true
	}
	prefix := field + "."
	for leaf := range leaves {
		if strings.HasPrefix(leaf, prefix) {
			return field, true
		}
	}
	return "", false
}

// unitLeavesMatch reports whether every shipped leaf matches the current
// value. Extra profile keys outside the unit are ignored.
func unitLeavesMatch(unit Unit, current any) bool {
	flat := currentLeaves(current)
	for leaf, value := range unitLeaves(unit.Value) {
		got, ok := flat[leaf]
		if !ok || hashValue(got) != hashValue(value) {
			return false
		}
	}
	return true
}

// promptUnits maps the shipped prompt/behaviour values onto their config
// domains. The image text fields use the config names, not the file tags.
func promptUnits(u defaults.User) []Unit {
	return []Unit{
		promptUnit("party_generation", "party_generation", map[string]any{
			"single":                  u.PartyGeneration.Single,
			"single_sticky":           u.PartyGeneration.SingleSticky,
			"group":                   u.PartyGeneration.Group,
			"group_sticky":            u.PartyGeneration.GroupSticky,
			"post_instruct":           u.PartyGeneration.PostInstruct,
			"post_instruct_piggyback": u.PartyGeneration.PostInstructPiggyback,
		}),
		promptUnit("universe_generation", "universe_generation", map[string]any{
			"user": map[string]any{
				"header":         u.UniverseGeneration.User.Header,
				"footer":         u.UniverseGeneration.User.Footer,
				"final_instruct": u.UniverseGeneration.User.FinalInstruct,
			},
			"party": map[string]any{
				"pacing": map[string]any{
					"select": u.UniverseGeneration.Party.Pacing.Select,
					"index":  u.UniverseGeneration.Party.Pacing.Index,
				},
				"header":         u.UniverseGeneration.Party.Header,
				"footer":         u.UniverseGeneration.Party.Footer,
				"post_instruct":  u.UniverseGeneration.Party.PostInstruct,
				"final_instruct": u.UniverseGeneration.Party.FinalInstruct,
			},
		}),
		promptUnit("db", "db", u.DB),
		promptUnit("guided", "guided", u.Guided),
		promptUnit("instruct_grouping", "instruct_grouping", map[string]any{
			"instruct_system_header":   u.InstructGrouping.SystemHeader,
			"instruct_system_footer":   u.InstructGrouping.SystemFooter,
			"instruct_scenario_header": u.InstructGrouping.ScenarioHeader,
			"instruct_scenario_footer": u.InstructGrouping.ScenarioFooter,
			"instruct_static_header":   u.InstructGrouping.StaticHeader,
			"instruct_static_footer":   u.InstructGrouping.StaticFooter,
			"instruct_volatile_header": u.InstructGrouping.VolatileHeader,
			"instruct_volatile_footer": u.InstructGrouping.VolatileFooter,
		}),
		promptUnit("party_prefix", "party_prefix", u.PartyPrefix),
		promptUnit("party_suffix", "party_suffix", u.PartySuffix),
		promptUnit("image_text", "image", map[string]any{
			"image_textgen_pre":        u.Image.TextgenPre,
			"image_textgen_post":       u.Image.TextgenPost,
			"image_focus_instructions": focusMap(u.Image.FocusInstructions),
			"image_prompt":             u.Image.Prompt,
			"image_negativeprompt":     u.Image.Negative,
		}),
	}
}

func focusMap(in map[string]string) map[string]any {
	out := make(map[string]any, len(in))
	for key, value := range in {
		out[key] = value
	}
	return out
}

func promptUnit(id, domain string, value any) Unit {
	values := normalizeValue(value)
	return Unit{
		ID:      id,
		Domain:  domain,
		Source:  "defines#user." + id,
		Value:   values,
		Version: hashValue(unitLeaves(values)),
	}
}

// normalizeValue converts a struct to a generic map so merging and hashing use
// one representation.
func normalizeValue(value any) any {
	switch v := value.(type) {
	case string, bool, float64, int, nil:
		return v
	}
	raw, err := json.Marshal(value)
	if err != nil {
		return value
	}
	var out any
	if err := json.Unmarshal(raw, &out); err != nil {
		return value
	}
	return out
}

// domainValue returns the stored value for one config domain.
func domainValue(profile user.Profile, domain string) (any, bool) {
	value, ok := profile.Config[domain]
	return value, ok
}

// mergeUnit overlays a seed value. Objects merge key by key; a scalar replaces
// (or is skipped by onlyMissing when the domain already exists).
func mergeUnit(current any, has bool, seed any, onlyMissing bool) any {
	if onlyMissing && has {
		if currentMap, ok := current.(map[string]any); ok {
			if seedMap, ok := seed.(map[string]any); ok {
				return mergeObjects(currentMap, seedMap, true)
			}
		}
		return current
	}
	if currentMap, ok := current.(map[string]any); ok {
		if seedMap, ok := seed.(map[string]any); ok {
			return mergeObjects(currentMap, seedMap, false)
		}
	}
	return seed
}

// mergeUnitFields copies only the selected leaves of a seed value over the
// current one. Unselected profile keys survive, including keys outside the
// unit's shipped leaves. A selected field may name an object subtree (for
// example scroll.budget): the whole subtree is replaced by the shipped value,
// so leaves omitted from the shipment (zero values) and profile-only keys are
// dropped.
func mergeUnitFields(current any, has bool, seed any, fields []string) any {
	if len(fields) == 0 {
		return mergeUnit(current, has, seed, false)
	}
	seedMap, ok := seed.(map[string]any)
	if !ok {
		return cloneValue(seed)
	}
	out := map[string]any{}
	if has {
		if currentMap, ok := current.(map[string]any); ok {
			out = cloneMap(currentMap)
		}
	}
	for _, leaf := range fields {
		if value, ok := lookupPath(seedMap, leaf); ok {
			setPath(out, leaf, cloneValue(value))
		}
	}
	return out
}

// pathValue reads one dotted path from any value tree.
func pathValue(root any, path string) (any, bool) {
	current := root
	for _, part := range strings.Split(path, ".") {
		next, ok := current.(map[string]any)
		if !ok {
			return nil, false
		}
		current, ok = next[part]
		if !ok {
			return nil, false
		}
	}
	return current, true
}

// replaceSubtreeFields rewrites selected object subtrees into a merge patch:
// shipped keys carry their value and profile-only keys carry null so the
// deep profile merge drops them. Scalar/array selections are left as values
// because they replace outright.
func replaceSubtreeFields(original, next any, fields []string) any {
	out, ok := cloneValue(next).(map[string]any)
	if !ok {
		return cloneValue(next)
	}
	for _, field := range fields {
		value, ok := pathValue(next, field)
		if !ok {
			continue
		}
		if _, isObject := value.(map[string]any); !isObject {
			continue
		}
		base, _ := pathValue(original, field)
		setPath(out, field, replaceValue(base, value))
	}
	return out
}

// replaceValue builds a deep-merge replacement for one subtree: target keys
// keep their value, and keys absent from the target become null deletions.
func replaceValue(current, target any) any {
	targetMap, ok := target.(map[string]any)
	if !ok {
		return cloneValue(target)
	}
	currentMap, _ := current.(map[string]any)
	out := make(map[string]any, len(targetMap)+len(currentMap))
	for key, value := range targetMap {
		out[key] = replaceValue(currentMap[key], value)
	}
	for key := range currentMap {
		if _, present := targetMap[key]; !present {
			out[key] = nil
		}
	}
	return out
}

func appendUnique(values []string, value string) []string {
	for _, existing := range values {
		if existing == value {
			return values
		}
	}
	return append(values, value)
}

// lookupPath reads one dotted leaf from a map tree.
func lookupPath(root map[string]any, path string) (any, bool) {
	var current any = root
	for _, part := range strings.Split(path, ".") {
		next, ok := current.(map[string]any)
		if !ok {
			return nil, false
		}
		current, ok = next[part]
		if !ok {
			return nil, false
		}
	}
	return current, true
}

// setPath writes one dotted leaf into a map tree, replacing a non-map
// intermediate value with a map.
func setPath(dst map[string]any, path string, value any) {
	parts := strings.Split(path, ".")
	current := dst
	for _, part := range parts[:len(parts)-1] {
		next, ok := current[part].(map[string]any)
		if !ok {
			next = map[string]any{}
			current[part] = next
		}
		current = next
	}
	current[parts[len(parts)-1]] = value
}

func cloneMap(src map[string]any) map[string]any {
	out := make(map[string]any, len(src))
	for key, value := range src {
		out[key] = cloneValue(value)
	}
	return out
}

func cloneValue(value any) any {
	switch v := value.(type) {
	case map[string]any:
		return cloneMap(v)
	case []any:
		out := make([]any, len(v))
		for i, item := range v {
			out[i] = cloneValue(item)
		}
		return out
	default:
		return v
	}
}

// mergeObjects overlays seed onto current. Nested objects merge; arrays and
// scalars replace. onlyMissing keeps a present current leaf.
func mergeObjects(current, seed map[string]any, onlyMissing bool) map[string]any {
	out := make(map[string]any, len(current)+len(seed))
	for key, value := range current {
		out[key] = value
	}
	for key, value := range seed {
		if seedMap, ok := value.(map[string]any); ok {
			if currentMap, ok := out[key].(map[string]any); ok {
				out[key] = mergeObjects(currentMap, seedMap, onlyMissing)
				continue
			}
		}
		if onlyMissing {
			if _, exists := out[key]; exists {
				continue
			}
		}
		out[key] = value
	}
	return out
}

// unitLeaves flattens an object to dotted leaves; a scalar is one `self` leaf.
func unitLeaves(value any) map[string]any {
	if m, ok := value.(map[string]any); ok {
		return flatten(m, "")
	}
	return map[string]any{"self": value}
}

// currentLeaves flattens the profile value for one unit's domain. A scalar
// domain becomes the `self` leaf; an absent domain yields no leaves.
func currentLeaves(current any) map[string]any {
	if m, ok := current.(map[string]any); ok {
		return flatten(m, "")
	}
	if current != nil {
		return map[string]any{"self": current}
	}
	return map[string]any{}
}

// diffFields lists the shipped leaves whose value differs from the profile and
// carries both values for the update prompt.
func diffFields(unit Unit, current any) []FieldDiff {
	shipped := unitLeaves(unit.Value)
	flat := currentLeaves(current)
	var out []FieldDiff
	for leaf, value := range shipped {
		got, ok := flat[leaf]
		if ok && hashValue(got) == hashValue(value) {
			continue
		}
		field := leaf
		if leaf == "self" {
			field = unit.Domain
		}
		diff := FieldDiff{Field: field, Shipped: value}
		if ok {
			diff.Current = got
		}
		out = append(out, diff)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Field < out[j].Field })
	return out
}

// editedFields lists the leaves whose current value hash differs from the
// seeded one. A missing leaf counts as edited (a clear returns to inheritance).
func editedFields(unit Unit, current any, seeded map[string]string) []string {
	leaves := leafHashes(unitLeaves(unit.Value))
	if seeded == nil {
		seeded = leaves
	}
	flat := currentLeaves(current)
	var edited []string
	for leaf, seededHash := range leaves {
		want, ok := seeded[leaf]
		if !ok {
			want = seededHash
		}
		got, ok := flat[leaf]
		if !ok || hashValue(got) != want {
			key := leaf
			if leaf == "self" {
				key = unit.Domain
			}
			edited = append(edited, key)
		}
	}
	sort.Strings(edited)
	return edited
}

// sameValue compares two domains by canonical leaf hash.
func sameValue(a, b any) bool {
	fa, fb := unitLeaves(a), unitLeaves(b)
	if len(fa) != len(fb) {
		return false
	}
	for leaf, av := range fa {
		bv, ok := fb[leaf]
		if !ok || hashValue(av) != hashValue(bv) {
			return false
		}
	}
	return true
}

// flatten collects every scalar/array leaf under a dotted path.
func flatten(value map[string]any, prefix string) map[string]any {
	out := map[string]any{}
	for key, v := range value {
		path := key
		if prefix != "" {
			path = prefix + "." + key
		}
		if nested, ok := v.(map[string]any); ok {
			for k, nv := range flatten(nested, path) {
				out[k] = nv
			}
			continue
		}
		out[path] = v
	}
	return out
}

func leafHashes(values map[string]any) map[string]string {
	out := map[string]string{}
	for path, value := range flatten(values, "") {
		out[path] = hashValue(value)
	}
	return out
}

// hashValue hashes one leaf or a whole leaf map. Strings are normalized
// (trimmed per line, CRLF -> LF) so formatting-only churn does not raise an
// update.
func hashValue(value any) string {
	if m, ok := value.(map[string]any); ok {
		leaves := leafHashes(m)
		keys := make([]string, 0, len(leaves))
		for key := range leaves {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		h := sha256.New()
		for _, key := range keys {
			h.Write([]byte(key))
			h.Write([]byte{0})
			h.Write([]byte(leaves[key]))
			h.Write([]byte{0})
		}
		return hex.EncodeToString(h.Sum(nil))
	}
	normalized := normalizeScalar(value)
	raw, err := json.Marshal(normalized)
	if err != nil {
		raw = []byte(fmt.Sprint(value))
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func normalizeScalar(value any) any {
	switch v := value.(type) {
	case string:
		lines := strings.Split(strings.ReplaceAll(v, "\r\n", "\n"), "\n")
		for i := range lines {
			lines[i] = strings.TrimRight(lines[i], " \t")
		}
		return strings.Join(lines, "\n")
	case map[string]any:
		out := make(map[string]any, len(v))
		for key, item := range v {
			out[key] = normalizeScalar(item)
		}
		return out
	case []any:
		out := make([]any, len(v))
		for i, item := range v {
			out[i] = normalizeScalar(item)
		}
		return out
	default:
		return value
	}
}
