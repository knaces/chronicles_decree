package chat

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"sort"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
	vals "chronicles-decree/server/internal/values"
)

// Settings is the sparse chat-settings aggregate (chat_settings single row).
// Values holds only registered flat dotted keys; absent keys inherit.
type Settings struct {
	Values    map[string]any `json:"values"`
	Revision  int64          `json:"revision"`
	UpdatedAt int64          `json:"updated_at"`
}

// Built-in chat settings keys owned by this package. Other packages refer to
// these constants instead of repeating the dotted key literals.
const (
	SettingUniverseID          = "universe_id"
	SettingScenario            = "scenario"
	SettingConnectionID        = "connection_id"
	SettingPromptbookRefs      = "promptbook.refs"
	SettingLorebookRefs        = "lorebook.refs"
	SettingGreetings           = "greetings"
	SettingGreetingIndex       = "greeting_index"
	SettingTogglesInstructions = "toggles.instructions"
	SettingTogglesPromptbook   = "toggles.promptbook"
	SettingTogglesLorebook     = "toggles.lorebook"
	// SettingTogglesLoreEntries switches single entries of the card's lorebook,
	// of party members and of attached library lorebooks, by the entry's Ref. An entry of a chat
	// lorebook has its own switch.
	SettingTogglesLoreEntries = "toggles.lore_entries"
	// SettingLoreChanges holds the chat's own values for single entries of the
	// card's lorebook and the attached library books, by the same names.
	SettingLoreChanges   = "lorebook.changes"
	SettingRegexDisabled = "regex.disabled"
	SettingActionsDB     = "actions.toggles.db"
	// SettingActionsTexts lets cards and the model reword replies and set
	// compressed texts (MayChangeTexts); absent is off.
	SettingActionsTexts = "actions.toggles.texts"
	// SettingInternetPictures says whether pictures in messages that lie
	// outside this app are loaded: ask, always, or never.
	SettingInternetPictures = "chat.internet_pictures"
)

// LorebookToggleUniverse is the key of the card's own lorebook in
// toggles.lorebook; the other key is LorebookToggleChat. A missing key is on.
const LorebookToggleUniverse = "universe"

// CharacterLoreRef is how a chat names an entry of a character's own lorebook.
func CharacterLoreRef(characterID, entryID string) string {
	return "character:" + characterID + ":" + entryID
}

// LorebookOff reports whether the chat switched one of its lorebooks off.
func LorebookOff(values map[string]any, key string) bool {
	toggles, _ := settingBoolMap(values[SettingTogglesLorebook])
	on, set := toggles[key]
	return set && !on
}

// LoreEntryToggles are the entries the chat switched itself; one that is
// missing is as its lorebook says.
func LoreEntryToggles(values map[string]any) map[string]bool {
	toggles, _ := settingBoolMap(values[SettingTogglesLoreEntries])
	return toggles
}

// LoreEntryChange is what one chat says differently about a lorebook entry it
// does not own: a patch over what the lorebook says now, or that the chat does
// not have the entry. Name, Book and Base, the entry as it was when the chat
// changed it, let the chat keep the entry when its lorebook loses it.
type LoreEntryChange struct {
	Name string          `json:"name"`
	Book string          `json:"book"` // LorebookToggleUniverse, or the id of a library book or a character
	Base json.RawMessage `json:"base"`
	Spec lore.Changes    `json:"spec,omitempty"`
	// Removed takes the entry out of the chat until the user brings it back.
	Removed bool `json:"removed,omitempty"`
}

// Entry is the changed entry over name and spec, what its lorebook says now. Without one,
// or when the changes no longer fit it, it is the entry as the chat last had it.
func (c LoreEntryChange) Entry(name string, spec json.RawMessage) (lore.Entry, error) {
	if spec != nil {
		if merged, err := lore.Change(spec, c.Spec); err == nil {
			if entry, err := lore.Normalize(name, merged); err == nil {
				return entry, nil
			}
		}
	}
	merged, err := lore.Change(c.Base, c.Spec)
	if err != nil {
		return lore.Entry{}, err
	}
	return lore.Normalize(c.Name, merged)
}

func parseLoreChanges(raw json.RawMessage) (any, error) {
	var changes map[string]LoreEntryChange
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&changes); err != nil || changes == nil {
		return nil, errors.New("must be an object of entry changes")
	}
	for ref, change := range changes {
		card, own := strings.HasPrefix(ref, "card:"), strings.HasPrefix(ref, "character:")
		if !card && !own && !strings.HasPrefix(ref, "book:") {
			return nil, fmt.Errorf("%q: must be card:<entry id>, book:<entry id> or character:<character id>:<entry id>", ref)
		}
		if change.Name == "" || change.Book == "" || card != (change.Book == LorebookToggleUniverse) ||
			own && !strings.HasPrefix(ref, CharacterLoreRef(change.Book, "")) {
			return nil, fmt.Errorf("%q: name and book must say which entry it is", ref)
		}
		if len(change.Spec) == 0 && !change.Removed {
			return nil, fmt.Errorf("%q: must change a field or remove the entry", ref)
		}
		if err := change.Spec.Validate(); err != nil {
			return nil, fmt.Errorf("%q: %w", ref, err)
		}
		if _, err := change.Entry("", nil); err != nil {
			return nil, fmt.Errorf("%q: base: %w", ref, err)
		}
	}
	return changes, nil
}

// LoreChanges are the entries the chat changed or removed, by entry ref.
func LoreChanges(values map[string]any) map[string]LoreEntryChange {
	raw, err := json.Marshal(values[SettingLoreChanges])
	if err != nil {
		return nil
	}
	var changes map[string]LoreEntryChange
	if err := json.Unmarshal(raw, &changes); err != nil {
		return nil
	}
	return changes
}

func invalidSetting(key, reason string) error {
	return apperr.Validation("invalid chat settings", key+": "+reason)
}

// SettingParser validates and canonicalizes one non-null JSON settings value.
// Errors are wrapped by the registry as validation errors for the key.
type SettingParser func(raw json.RawMessage) (any, error)

// SettingKey registers one typed flat chat settings key in the single chat
// settings registry. Owning packages (for example party) register their
// namespaced keys at space construction.
type SettingKey struct {
	Key   string
	Parse SettingParser
	// ConnectionRef marks a registered key whose non-empty string value must
	// name an existing profile connection when settings are patched. Empty
	// values and cleared keys are allowed.
	ConnectionRef bool
	// KeepsPrompt marks a key no story, party or reaction prompt reads, one that
	// only picks a connection, or one whose effect every pull compares with what
	// was sent, as it does for lore. A change of it does not build the chat's
	// prompts anew. Leave it out when unsure: a stale prompt is worse than a
	// lost cache.
	KeepsPrompt bool
}

func rawIsJSONNull(raw json.RawMessage) bool {
	return bytes.Equal(bytes.TrimSpace(raw), []byte("null"))
}

// ParseStringSetting strictly parses a trimmed string setting value. JSON
// null, non-strings, and malformed JSON reject.
func ParseStringSetting(raw json.RawMessage) (any, error) {
	if rawIsJSONNull(raw) {
		return nil, errors.New("must be a string")
	}
	var s string
	if err := json.Unmarshal(raw, &s); err != nil {
		return nil, errors.New("must be a string")
	}
	return strings.TrimSpace(s), nil
}

// ParseStringArraySetting strictly parses a string-array setting value. JSON
// null, non-arrays, and malformed JSON reject; an empty valid array returns a
// fresh non-nil slice.
func ParseStringArraySetting(raw json.RawMessage) (any, error) {
	if rawIsJSONNull(raw) {
		return nil, errors.New("must be a string array")
	}
	var list []string
	if err := json.Unmarshal(raw, &list); err != nil {
		return nil, errors.New("must be a string array")
	}
	if list == nil {
		list = []string{}
	}
	return append([]string{}, list...), nil
}

// ParseRefArraySetting strictly parses a string-array setting value and
// normalizes trimmed, non-empty, de-duplicated refs in first-seen order. JSON
// null, non-arrays, and malformed JSON reject.
func ParseRefArraySetting(raw json.RawMessage) (any, error) {
	if rawIsJSONNull(raw) {
		return nil, errors.New("must be a string array")
	}
	var list []string
	if err := json.Unmarshal(raw, &list); err != nil {
		return nil, errors.New("must be a string array")
	}
	return vals.NormalizeRefs(list), nil
}

// ParseIntSetting returns a SettingParser for an integer setting with a
// minimum bound and error message. JSON null, non-integers, and malformed JSON
// reject.
func ParseIntSetting(min int, minMsg string) SettingParser {
	return func(raw json.RawMessage) (any, error) {
		if rawIsJSONNull(raw) {
			return nil, errors.New("must be an integer")
		}
		var n int
		if err := json.Unmarshal(raw, &n); err != nil {
			return nil, errors.New("must be an integer")
		}
		if n < min {
			return nil, errors.New(minMsg)
		}
		return n, nil
	}
}

// ParseBoolMapSetting strictly parses an object of booleans. JSON null,
// non-objects, and non-boolean values reject.
func ParseBoolMapSetting(raw json.RawMessage) (any, error) {
	if rawIsJSONNull(raw) {
		return nil, errors.New("must be an object of booleans")
	}
	var m map[string]bool
	if err := json.Unmarshal(raw, &m); err != nil {
		return nil, errors.New("must be an object of booleans")
	}
	if m == nil {
		m = map[string]bool{}
	}
	return vals.CloneMapNonNil(m), nil
}

// ParseBoolSetting strictly parses a boolean setting value. JSON null,
// non-booleans, and malformed JSON reject.
func ParseBoolSetting(raw json.RawMessage) (any, error) {
	if rawIsJSONNull(raw) {
		return nil, errors.New("must be a boolean")
	}
	var b bool
	if err := json.Unmarshal(raw, &b); err != nil {
		return nil, errors.New("must be a boolean")
	}
	return b, nil
}

func parseInternetPictures(raw json.RawMessage) (any, error) {
	value, err := ParseStringSetting(raw)
	if choice, _ := value.(string); err == nil && !slices.Contains([]string{"ask", "always", "never"}, choice) {
		return nil, errors.New("must be ask, always, or never")
	}
	return value, err
}

func builtinSettingParsers() map[string]SettingParser {
	return map[string]SettingParser{
		SettingUniverseID:          ParseStringSetting,
		SettingScenario:            ParseStringSetting,
		SettingConnectionID:        ParseStringSetting,
		SettingPromptbookRefs:      ParseRefArraySetting,
		SettingLorebookRefs:        ParseRefArraySetting,
		SettingGreetings:           ParseStringArraySetting,
		SettingGreetingIndex:       ParseIntSetting(0, "must be >= 0"),
		SettingTogglesInstructions: ParseBoolMapSetting,
		SettingTogglesPromptbook:   ParseBoolMapSetting,
		SettingTogglesLorebook:     ParseBoolMapSetting,
		SettingTogglesLoreEntries:  ParseBoolMapSetting,
		SettingLoreChanges:         parseLoreChanges,
		SettingRegexDisabled:       ParseStringArraySetting,
		SettingActionsDB:           ParseBoolSetting,
		SettingActionsTexts:        ParseBoolSetting,
		SettingChatType:            parseChatType,
		SettingInternetPictures:    parseInternetPictures,
	}
}

// RegisterSettingKeys adds namespaced typed keys to the single chat settings
// registry. Duplicate or malformed keys reject atomically without registering
// any key from the batch.
func (m *Manager) RegisterSettingKeys(keys ...SettingKey) error {
	if len(keys) == 0 {
		return nil
	}
	m.settingsMu.Lock()
	defer m.settingsMu.Unlock()
	pending := make(map[string]SettingParser, len(keys))
	pendingRefs := make(map[string]bool, len(keys))
	pendingKeeps := make(map[string]bool, len(keys))
	for _, k := range keys {
		key := strings.TrimSpace(k.Key)
		if key == "" || key != k.Key || strings.ContainsAny(key, " \t\r\n") {
			return apperr.Validation("invalid chat setting key", k.Key)
		}
		if k.Parse == nil {
			return apperr.Validation("invalid chat setting key", key+": parser is required")
		}
		if _, exists := m.settingKeys[key]; exists {
			return apperr.Validation("invalid chat setting key", key+": already registered")
		}
		if _, exists := pending[key]; exists {
			return apperr.Validation("invalid chat setting key", key+": duplicate key")
		}
		pending[key] = k.Parse
		if k.KeepsPrompt {
			pendingKeeps[key] = true
		}
		if k.ConnectionRef {
			pendingRefs[key] = true
		}
	}
	if m.connectionRefKeys == nil {
		m.connectionRefKeys = make(map[string]bool)
	}
	for key, parse := range pending {
		m.settingKeys[key] = parse
		if pendingRefs[key] {
			m.connectionRefKeys[key] = true
		}
		if pendingKeeps[key] {
			m.promptFreeKeys[key] = true
		}
	}
	return nil
}

// keepsPrompt reports whether every setting that differs is one that leaves the
// prompts of the chat as they are. Both maps are in their stored form.
func (m *Manager) keepsPrompt(before, after map[string]any) bool {
	m.settingsMu.RLock()
	defer m.settingsMu.RUnlock()
	differs := func(a, b map[string]any) bool {
		for key, value := range a {
			other, set := b[key]
			if (!set || !reflect.DeepEqual(value, other)) && !m.promptFreeKeys[key] {
				return true
			}
		}
		return false
	}
	return !differs(before, after) && !differs(after, before)
}

func (m *Manager) settingParser(key string) (SettingParser, bool) {
	m.settingsMu.RLock()
	defer m.settingsMu.RUnlock()
	parse, ok := m.settingKeys[key]
	return parse, ok
}

// ConnectionRefKeys returns the sorted union of the built-in connection_id
// setting key and every registered setting key marked ConnectionRef. The
// provider connection delete guard scans these keys through the chat settings
// snapshot. Safe for concurrent use with setting registration.
func (m *Manager) ConnectionRefKeys() []string {
	m.settingsMu.RLock()
	defer m.settingsMu.RUnlock()
	set := make(map[string]struct{}, len(m.connectionRefKeys)+1)
	set[SettingConnectionID] = struct{}{}
	for key := range m.connectionRefKeys {
		set[key] = struct{}{}
	}
	out := make([]string, 0, len(set))
	for key := range set {
		out = append(out, key)
	}
	sort.Strings(out)
	return out
}

// normalizeSettingValue strictly converts one patch or stored value through
// JSON into the registered typed value for key.
func (m *Manager) normalizeSettingValue(key string, value any) (any, error) {
	parse, ok := m.settingParser(key)
	if !ok {
		return nil, invalidSetting(key, "unknown key")
	}
	if value == nil {
		return nil, invalidSetting(key, "null is not allowed; use clear")
	}
	raw, err := json.Marshal(value)
	if err != nil {
		return nil, invalidSetting(key, "value is not JSON encodable")
	}
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return nil, invalidSetting(key, "null is not allowed; use clear")
	}
	out, err := parse(trimmed)
	if err != nil {
		if _, ok := apperr.From(err); ok {
			return nil, err
		}
		return nil, invalidSetting(key, err.Error())
	}
	return out, nil
}

type typedSettings struct {
	hasUniverse   bool
	universeID    string
	hasScenario   bool
	scenario      string
	hasConnection bool
	connectionID  string
	hasRefs       bool
	refs          []string
	hasLoreRefs   bool
	loreRefs      []string
	hasGreetings  bool
	greetings     []string
	hasIndex      bool
	index         int
}

func (m *Manager) typedSettingsFromValues(values map[string]any) (typedSettings, error) {
	var ts typedSettings
	for key, value := range values {
		if _, ok := m.settingParser(key); !ok {
			// Unknown persisted keys are preserved untouched and skipped by
			// the typed projection; patch/clear inputs still reject them.
			continue
		}
		norm, err := m.normalizeSettingValue(key, value)
		if err != nil {
			return typedSettings{}, err
		}
		switch key {
		case SettingUniverseID:
			ts.hasUniverse, ts.universeID = true, norm.(string)
		case SettingScenario:
			ts.hasScenario, ts.scenario = true, norm.(string)
		case SettingConnectionID:
			ts.hasConnection, ts.connectionID = true, norm.(string)
		case SettingPromptbookRefs:
			ts.hasRefs, ts.refs = true, norm.([]string)
		case SettingLorebookRefs:
			ts.hasLoreRefs, ts.loreRefs = true, norm.([]string)
		case SettingGreetings:
			ts.hasGreetings, ts.greetings = true, norm.([]string)
		case SettingGreetingIndex:
			ts.hasIndex, ts.index = true, norm.(int)
		}
	}
	return ts, nil
}

func effectiveGreetings(ts typedSettings) ([]string, int) {
	var greetings []string
	if ts.hasGreetings {
		greetings = ts.greetings
	}
	idx := 0
	if ts.hasIndex {
		idx = ts.index
	}
	return greetings, idx
}

// effectiveStringSetting reads one trimmed string value from a raw settings
// map (empty when absent or non-string).
func effectiveStringSetting(values map[string]any, key string) string {
	raw, ok := values[key]
	if !ok {
		return ""
	}
	s, ok := raw.(string)
	if !ok {
		return ""
	}
	return strings.TrimSpace(s)
}

// isGreetingAffectingKey reports whether a chat settings key can rewrite the
// greeting boundary row (settings patch guard/selection flush trigger).
func isGreetingAffectingKey(key string) bool {
	switch key {
	case SettingGreetings, SettingGreetingIndex, SettingUniverseID, SettingScenario:
		return true
	default:
		return false
	}
}

func sameStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// validateConnectionRefSettings checks every registered key marked
// ConnectionRef whose resulting value is a non-empty string through the same
// connection existence hook used by the built-in connection_id key. A value that
// current holds already is not checked again.
func (m *Manager) validateConnectionRefSettings(ctx context.Context, values, current map[string]any) error {
	m.settingsMu.RLock()
	keys := make([]string, 0, len(m.connectionRefKeys))
	for key := range m.connectionRefKeys {
		keys = append(keys, key)
	}
	m.settingsMu.RUnlock()
	for _, key := range keys {
		raw, ok := values[key]
		if !ok {
			continue
		}
		connID, ok := raw.(string)
		if !ok {
			continue
		}
		connID = strings.TrimSpace(connID)
		if connID == "" || connID == effectiveStringSetting(current, key) {
			continue
		}
		exists, err := m.connectionExists(ctx, connID)
		if err != nil {
			return err
		}
		if !exists {
			return invalidSetting(key, "connection not found")
		}
	}
	return nil
}

// validateTypedSettings resolves the resulting universe/scenario/connection/
// promptbook/greeting references against hooks and validates greeting_index
// against the resulting greetings snapshot. It returns the resolved universe
// info (zero when no universe is selected) for greeting-row author derivation.
// What current names already may be gone since (deleted, or renamed in the card):
// it is not refused again, or no other setting of the chat could be saved.
func (m *Manager) validateTypedSettings(ctx context.Context, ts, current typedSettings) (UniverseInfo, error) {
	var info UniverseInfo
	var resolved bool
	if ts.hasUniverse && ts.universeID != "" {
		var err error
		info, resolved, err = m.resolveUniverse(ctx, ts.universeID)
		if err != nil {
			return UniverseInfo{}, err
		}
		if !resolved && ts.universeID != current.universeID {
			return UniverseInfo{}, invalidSetting(SettingUniverseID, "universe not found")
		}
	}
	sameScenario := ts.scenario == current.scenario && ts.universeID == current.universeID
	if ts.hasScenario && ts.scenario != "" && !sameScenario {
		if !ts.hasUniverse || ts.universeID == "" {
			return UniverseInfo{}, invalidSetting(SettingScenario, "scenario requires universe_id")
		}
		if !resolved {
			return UniverseInfo{}, invalidSetting(SettingUniverseID, "universe not found")
		}
		found := false
		for _, sc := range info.Scenarios {
			if sc.Name == ts.scenario {
				found = true
				break
			}
		}
		if !found {
			return UniverseInfo{}, invalidSetting(SettingScenario, "scenario not found in universe card")
		}
	}
	if ts.hasConnection && ts.connectionID != "" && ts.connectionID != current.connectionID {
		ok, err := m.connectionExists(ctx, ts.connectionID)
		if err != nil {
			return UniverseInfo{}, err
		}
		if !ok {
			return UniverseInfo{}, invalidSetting(SettingConnectionID, "connection not found")
		}
		if err := m.chatConnectionTypeError(ctx, ts.connectionID, SettingConnectionID, "invalid chat settings"); err != nil {
			return UniverseInfo{}, err
		}
	}
	if ts.hasRefs {
		for _, ref := range ts.refs {
			if slices.Contains(current.refs, ref) {
				continue
			}
			ok, err := m.promptbookExists(ctx, ref)
			if err != nil {
				return UniverseInfo{}, err
			}
			if !ok {
				return UniverseInfo{}, invalidSetting(SettingPromptbookRefs, "promptbook entry not found: "+ref)
			}
		}
	}
	if ts.hasLoreRefs {
		for _, ref := range ts.loreRefs {
			if slices.Contains(current.loreRefs, ref) {
				continue
			}
			ok, err := m.lorebookExists(ctx, ref)
			if err != nil {
				return UniverseInfo{}, err
			}
			if !ok {
				return UniverseInfo{}, invalidSetting(SettingLorebookRefs, "lorebook not found: "+ref)
			}
		}
	}
	greetings, idx := effectiveGreetings(ts)
	if len(greetings) == 0 {
		if idx != 0 {
			return UniverseInfo{}, invalidSetting(SettingGreetingIndex, "must be 0 when greetings is empty")
		}
	} else if idx < 0 || idx >= len(greetings) {
		return UniverseInfo{}, invalidSetting(SettingGreetingIndex, "out of range for greetings")
	}
	return info, nil
}

type settingsRow struct {
	dataJSON  string
	createdAt int64
	updatedAt int64
	revision  int64
}

func decodeSettingsMap(dataJSON string) (map[string]any, error) {
	values := map[string]any{}
	if strings.TrimSpace(dataJSON) == "" {
		return values, nil
	}
	if err := json.Unmarshal([]byte(dataJSON), &values); err != nil {
		return nil, apperr.Internal(fmt.Errorf("chat settings: decode data_json: %w", err))
	}
	if values == nil {
		values = map[string]any{}
	}
	return values, nil
}

func settingsFromRow(row settingsRow) (Settings, error) {
	values, err := decodeSettingsMap(row.dataJSON)
	if err != nil {
		return Settings{}, err
	}
	return Settings{Values: values, Revision: row.revision, UpdatedAt: row.updatedAt}, nil
}

func insertSettingsRowTx(ctx context.Context, tx storage.Tx, values map[string]any, now int64) error {
	dataJSON, err := json.Marshal(values)
	if err != nil {
		return apperr.Internal(err)
	}
	_, err = tx.Exec(ctx,
		`INSERT INTO chat_settings (id, data_json, created_at, updated_at, revision)
		 VALUES (1, ?, ?, ?, 1)`,
		string(dataJSON), now, now)
	return err
}

func readSettingsRowTx(ctx context.Context, tx storage.Tx) (settingsRow, error) {
	var (
		row      settingsRow
		dataJSON string
	)
	err := tx.QueryRow(ctx,
		`SELECT data_json, created_at, updated_at, revision FROM chat_settings WHERE id = 1`).
		Scan(&dataJSON, &row.createdAt, &row.updatedAt, &row.revision)
	if errors.Is(err, storage.ErrNoRows) {
		return settingsRow{}, apperr.NotFound("chat settings not found")
	}
	if err != nil {
		return settingsRow{}, err
	}
	row.dataJSON = dataJSON
	return row, nil
}

// SettingsValuesTx returns the decoded sparse chat settings values inside tx.
// Missing settings rows return apperr.NotFound.
func SettingsValuesTx(ctx context.Context, tx storage.Tx) (map[string]any, error) {
	row, err := readSettingsRowTx(ctx, tx)
	if err != nil {
		return nil, err
	}
	return decodeSettingsMap(row.dataJSON)
}

// GetSettings returns the sparse chat settings aggregate.
func (m *Manager) GetSettings(ctx context.Context, chatID string) (Settings, error) {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return Settings{}, err
	}
	defer sess.Release()
	var out Settings
	err = sess.DB.Read(ctx, func(tx storage.Tx) error {
		row, err := readSettingsRowTx(ctx, tx)
		if err != nil {
			return err
		}
		out, err = settingsFromRow(row)
		return err
	})
	if err != nil {
		return Settings{}, err
	}
	return out, nil
}

// PatchSettings applies sparse typed overrides and clears with revision CAS on
// chat_settings.revision. Only the registered keys are accepted as patch or
// clear inputs; unknown inputs, wrong types, and null patch values reject with
// apperr.Validation. Unknown keys already persisted in data_json are preserved
// untouched and skipped by the typed projection (malformed known keys still
// reject). Clear wins over a value for the same key; a cleared key that a chat
// takes over when it is made gets the profile value of now. The resulting
// universe/scenario/connection/promptbook/greetings references are validated
// before writing, except those the chat holds already. Greeting-row semantics:
//   - A universe_id/scenario change resolves the new scenario's greetings
//     (unless greetings/greeting_index are explicitly patched/cleared),
//     resets greeting_index to 0, and applies scenario-switch rules when the
//     resulting greetings are non-empty: a chat with no story rows replaces
//     its newest greeting (or creates the opening row when absent); a started
//     story replaces an existing tail greeting row (never stacks) or appends
//     the selected opener as a new greeting boundary/turn row at the tail.
//   - A greetings/greeting_index change without a scenario switch edits the
//     newest greeting row in place when it exists (creating a greeting row
//     when absent).
//   - An empty resulting greetings list leaves existing greeting rows
//     untouched (never blanks rows).
//
// Greeting-affecting patches require no registered live action (409 naming it).
// Greeting-row writes commit in the same transaction as the settings CAS
// (revision conflict rolls back). After commit and session release it publishes
// ChangeSettings, and ChangeEdited/ChangeAppended for the touched greeting row.
func (m *Manager) PatchSettings(ctx context.Context, chatID string, expectedRevision int64, patch map[string]any, clear []string) (Settings, error) {
	normalizedPatch := make(map[string]any, len(patch))
	touchesGreetings := false
	for key, value := range patch {
		key = strings.TrimSpace(key)
		norm, err := m.normalizeSettingValue(key, value)
		if err != nil {
			return Settings{}, err
		}
		normalizedPatch[key] = norm
		if isGreetingAffectingKey(key) {
			touchesGreetings = true
		}
	}
	clearSet := make(map[string]bool, len(clear))
	for _, key := range clear {
		key = strings.TrimSpace(key)
		if _, ok := m.settingParser(key); !ok {
			return Settings{}, invalidSetting(key, "unknown key")
		}
		clearSet[key] = true
		if isGreetingAffectingKey(key) {
			touchesGreetings = true
		}
	}
	if _, ok := normalizedPatch[SettingChatType]; ok || clearSet[SettingChatType] {
		return Settings{}, invalidSetting(SettingChatType, "is chosen when the chat is created")
	}
	explicitGreetings := clearSet[SettingGreetings]
	if _, ok := normalizedPatch[SettingGreetings]; ok && !clearSet[SettingGreetings] {
		explicitGreetings = true
	}
	explicitGreetingIndex := clearSet[SettingGreetingIndex]
	if _, ok := normalizedPatch[SettingGreetingIndex]; ok && !clearSet[SettingGreetingIndex] {
		explicitGreetingIndex = true
	}

	var defaults map[string]any
	if len(clearSet) > 0 {
		var err error
		if defaults, err = m.settingDefaults(ctx); err != nil {
			return Settings{}, err
		}
	}

	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return Settings{}, err
	}
	defer sess.Release()
	if touchesGreetings {
		if err := m.checkLiveAction(ctx, chatID); err != nil {
			return Settings{}, err
		}
	}
	reserved := m.reservedPositions(chatID)

	now := m.nowMs()
	var out Settings
	var greetingEditedID, greetingCreatedID string
	keepsPrompt := false
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		currentRow, err := readSettingsRowTx(ctx, tx)
		if err != nil {
			return err
		}
		current, err := settingsFromRow(currentRow)
		if err != nil {
			return err
		}
		if currentRow.revision != expectedRevision {
			return apperr.Conflict("chat settings revision conflict", current)
		}
		currentValues, err := decodeSettingsMap(currentRow.dataJSON)
		if err != nil {
			return err
		}
		currentTyped, err := m.typedSettingsFromValues(currentValues)
		if err != nil {
			return err
		}

		next := make(map[string]any, len(currentValues)+len(normalizedPatch))
		for k, v := range currentValues {
			next[k] = v
		}
		for key, value := range normalizedPatch {
			if clearSet[key] {
				continue
			}
			next[key] = value
		}
		for key := range clearSet {
			delete(next, key)
			if value, ok := defaults[key]; ok {
				next[key] = value
			}
		}

		curUniverse := effectiveStringSetting(currentValues, SettingUniverseID)
		curScenario := effectiveStringSetting(currentValues, SettingScenario)
		nextUniverseID := effectiveStringSetting(next, SettingUniverseID)
		nextScenario := effectiveStringSetting(next, SettingScenario)
		scenarioChanged := curUniverse != nextUniverseID || curScenario != nextScenario
		if scenarioChanged {
			var (
				info     UniverseInfo
				resolved bool
			)
			if nextUniverseID != "" {
				info, resolved, err = m.resolveUniverse(ctx, nextUniverseID)
				if err != nil {
					return err
				}
				if !resolved {
					return invalidSetting(SettingUniverseID, "universe not found")
				}
			}
			greetings := []string{}
			if nextScenario != "" {
				if nextUniverseID == "" {
					return invalidSetting(SettingScenario, "scenario requires universe_id")
				}
				if !resolved {
					return invalidSetting(SettingUniverseID, "universe not found")
				}
				found := false
				for _, sc := range info.Scenarios {
					if sc.Name == nextScenario {
						greetings = append([]string{}, sc.Greetings...)
						found = true
						break
					}
				}
				if !found {
					return invalidSetting(SettingScenario, "scenario not found in universe card")
				}
			}
			if !explicitGreetings {
				next[SettingGreetings] = greetings
			}
			if !explicitGreetingIndex {
				next[SettingGreetingIndex] = 0
			}
		}

		nextTyped, err := m.typedSettingsFromValues(next)
		if err != nil {
			return err
		}
		nextUniverse, err := m.validateTypedSettings(ctx, nextTyped, currentTyped)
		if err != nil {
			return err
		}
		if err := m.validateConnectionRefSettings(ctx, next, currentValues); err != nil {
			return err
		}

		curGreetings, curIdx := effectiveGreetings(currentTyped)
		nextGreetings, nextIdx := effectiveGreetings(nextTyped)
		greetingsChanged := !sameStrings(curGreetings, nextGreetings) || curIdx != nextIdx
		if len(nextGreetings) > 0 && nextIdx >= 0 && nextIdx < len(nextGreetings) &&
			(scenarioChanged || greetingsChanged) {
			author := nextUniverse.DisplayName
			newText, err := m.expandGreetingTx(ctx, tx, nextGreetings[nextIdx], author)
			if err != nil {
				return err
			}
			var greetID string
			var greetRev int64
			gerr := tx.QueryRow(ctx,
				`SELECT id, revision FROM chat_row WHERE origin = 'greeting'
				 ORDER BY position DESC, id DESC LIMIT 1`).Scan(&greetID, &greetRev)
			if gerr != nil && !errors.Is(gerr, storage.ErrNoRows) {
				return gerr
			}
			edited := false
			created := false
			// A greeting with turns after it is part of the story: its row stays
			// as it is, and another greeting starts from a branch.
			sealed := false
			if gerr == nil && !scenarioChanged {
				greeting, err := m.getRowTx(ctx, tx, greetID)
				if err != nil {
					return err
				}
				if err := m.requireLastTurnTx(ctx, tx, greeting); err != nil {
					if !apperr.Is(err, apperr.CodeValidation) || curIdx != nextIdx {
						return err
					}
					sealed = true
				}
			}
			if sealed {
				edited = true
			} else if scenarioChanged {
				rows, rerr := m.listAllRowsTx(ctx, tx)
				if rerr != nil {
					return rerr
				}
				deriveRows(rows)
				hasStory := false
				for _, row := range rows {
					if row.Origin != "greeting" {
						hasStory = true
						break
					}
				}
				tailIsGreeting := len(rows) > 0 && rows[len(rows)-1].Origin == "greeting"
				if hasStory && !tailIsGreeting {
					// Started story: append the selected opener as a new
					// greeting boundary/turn at the tail.
					pos, perr := m.alloc.Next(ctx, tx, reserved)
					if perr != nil {
						return perr
					}
					greeting := Row{
						ID:        library.NewID(),
						Position:  pos,
						Role:      "assistant",
						Author:    author,
						Text:      newText,
						Origin:    "greeting",
						Meta:      RowMeta{Phase: "greeting"},
						CreatedAt: now,
						UpdatedAt: now,
						Revision:  1,
					}
					if err := m.insertRowTx(ctx, tx, greeting); err != nil {
						return err
					}
					created = true
					greetingCreatedID = greeting.ID
				} else if tailIsGreeting {
					// Existing tail greeting is replaced, never stacked.
					tail := rows[len(rows)-1]
					if err := m.editRowTx(ctx, tx, tail.ID, tail.Revision, newText, now); err != nil {
						return err
					}
					edited = true
					greetingEditedID = tail.ID
				} else if gerr == nil {
					if err := m.editRowTx(ctx, tx, greetID, greetRev, newText, now); err != nil {
						return err
					}
					edited = true
					greetingEditedID = greetID
				}
			} else if gerr == nil {
				if err := m.editRowTx(ctx, tx, greetID, greetRev, newText, now); err != nil {
					return err
				}
				edited = true
				greetingEditedID = greetID
			}
			if !edited && !created {
				// Empty log (or no story rows) with no existing greeting row:
				// create the opening row.
				pos, perr := m.alloc.Next(ctx, tx, reserved)
				if perr != nil {
					return perr
				}
				greeting := Row{
					ID:        library.NewID(),
					Position:  pos,
					Role:      "assistant",
					Author:    author,
					Text:      newText,
					Origin:    "greeting",
					Meta:      RowMeta{Phase: "greeting"},
					CreatedAt: now,
					UpdatedAt: now,
					Revision:  1,
				}
				if err := m.insertRowTx(ctx, tx, greeting); err != nil {
					return err
				}
				greetingCreatedID = greeting.ID
			}
		}

		dataJSON, err := json.Marshal(next)
		if err != nil {
			return apperr.Internal(err)
		}
		matched, err := storage.ExecCAS(ctx, tx,
			`UPDATE chat_settings SET data_json = ?, updated_at = ?, revision = revision + 1
			 WHERE id = 1 AND revision = ?`,
			string(dataJSON), now, expectedRevision)
		if err != nil {
			return err
		}
		if !matched {
			freshRow, rerr := readSettingsRowTx(ctx, tx)
			if rerr != nil {
				return rerr
			}
			fresh, serr := settingsFromRow(freshRow)
			if serr != nil {
				return serr
			}
			return apperr.Conflict("chat settings revision conflict", fresh)
		}
		values, err := decodeSettingsMap(string(dataJSON))
		if err != nil {
			return err
		}
		if curUniverse != nextUniverseID && nextUniverseID != "" && m.hooks.UniverseChanged != nil {
			if err := m.hooks.UniverseChanged(ctx, tx); err != nil {
				return err
			}
		}
		keepsPrompt = m.keepsPrompt(currentValues, values)
		out = Settings{Values: values, Revision: currentRow.revision + 1, UpdatedAt: now}
		return nil
	})
	if err != nil {
		return Settings{}, err
	}
	sess.Release()
	if greetingEditedID != "" {
		m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeEdited, OldestTouched: greetingEditedID, RefID: greetingEditedID})
	}
	if greetingCreatedID != "" {
		m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeAppended, RefID: greetingCreatedID})
	}
	m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeSettings, KeepsPrompt: keepsPrompt})
	return out, nil
}
