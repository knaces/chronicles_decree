package chat

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/library"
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
	SettingMaxTokens           = "context.settings.max_tokens"
	SettingRebuildTurns        = "context.settings.rebuild_turns"
	SettingTogglesInstructions = "toggles.instructions"
	SettingTogglesPromptbook   = "toggles.promptbook"
	SettingRegexDisabled       = "regex.disabled"
	SettingActionsDB           = "actions.toggles.db"
)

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

func builtinSettingParsers() map[string]SettingParser {
	return map[string]SettingParser{
		SettingUniverseID:          ParseStringSetting,
		SettingScenario:            ParseStringSetting,
		SettingConnectionID:        ParseStringSetting,
		SettingPromptbookRefs:      ParseRefArraySetting,
		SettingLorebookRefs:        ParseRefArraySetting,
		SettingGreetings:           ParseStringArraySetting,
		SettingGreetingIndex:       ParseIntSetting(0, "must be >= 0"),
		SettingMaxTokens:           ParseIntSetting(1, "must be > 0"),
		SettingRebuildTurns:        ParseIntSetting(0, "must be >= 0"),
		SettingTogglesInstructions: ParseBoolMapSetting,
		SettingTogglesPromptbook:   ParseBoolMapSetting,
		SettingRegexDisabled:       ParseStringArraySetting,
		SettingActionsDB:           ParseBoolSetting,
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
	}
	return nil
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
// connection existence hook used by the built-in connection_id key.
func (m *Manager) validateConnectionRefSettings(ctx context.Context, values map[string]any) error {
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
		if connID == "" {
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
func (m *Manager) validateTypedSettings(ctx context.Context, ts typedSettings) (UniverseInfo, error) {
	var info UniverseInfo
	var resolved bool
	if ts.hasUniverse && ts.universeID != "" {
		var err error
		info, resolved, err = m.resolveUniverse(ctx, ts.universeID)
		if err != nil {
			return UniverseInfo{}, err
		}
		if !resolved {
			return UniverseInfo{}, invalidSetting(SettingUniverseID, "universe not found")
		}
	}
	if ts.hasScenario && ts.scenario != "" {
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
	if ts.hasConnection && ts.connectionID != "" {
		ok, err := m.connectionExists(ctx, ts.connectionID)
		if err != nil {
			return UniverseInfo{}, err
		}
		if !ok {
			return UniverseInfo{}, invalidSetting(SettingConnectionID, "connection not found")
		}
	}
	if ts.hasRefs {
		for _, ref := range ts.refs {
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
	values    map[string]any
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
// reject). Clear wins over a value for the same key. The resulting
// universe/scenario/connection/promptbook/greetings references are validated
// before writing. When greetings or greeting_index changes: if the resulting
// greetings list is non-empty and the newest greeting row exists it is edited
// in place (clearing summary/compressed, refreshing FTS, revoking the lease);
// if non-empty and no greeting row exists a new greeting boundary row is
// created in the same transaction (allocator position, FTS insert, author from
// the resolved universe display name); if the resulting list is empty the
// existing newest greeting row is left untouched. Older greeting rows stay
// sealed. After commit and session release it publishes ChangeSettings (plus
// ChangeEdited or ChangeAppended for the greeting row when touched).
func (m *Manager) PatchSettings(ctx context.Context, chatID string, expectedRevision int64, patch map[string]any, clear []string) (Settings, error) {
	normalizedPatch := make(map[string]any, len(patch))
	for key, value := range patch {
		key = strings.TrimSpace(key)
		norm, err := m.normalizeSettingValue(key, value)
		if err != nil {
			return Settings{}, err
		}
		normalizedPatch[key] = norm
	}
	clearSet := make(map[string]bool, len(clear))
	for _, key := range clear {
		key = strings.TrimSpace(key)
		if _, ok := m.settingParser(key); !ok {
			return Settings{}, invalidSetting(key, "unknown key")
		}
		clearSet[key] = true
	}

	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return Settings{}, err
	}
	defer sess.Release()
	reserved := m.reservedPositions(chatID)

	now := m.nowMs()
	var out Settings
	var greetingEditedID, greetingCreatedID string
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
		}

		nextTyped, err := m.typedSettingsFromValues(next)
		if err != nil {
			return err
		}
		nextUniverse, err := m.validateTypedSettings(ctx, nextTyped)
		if err != nil {
			return err
		}
		if err := m.validateConnectionRefSettings(ctx, next); err != nil {
			return err
		}

		curGreetings, curIdx := effectiveGreetings(currentTyped)
		nextGreetings, nextIdx := effectiveGreetings(nextTyped)
		if (!sameStrings(curGreetings, nextGreetings) || curIdx != nextIdx) &&
			len(nextGreetings) > 0 && nextIdx >= 0 && nextIdx < len(nextGreetings) {
			newText := nextGreetings[nextIdx]
			var greetID string
			var greetRev int64
			gerr := tx.QueryRow(ctx,
				`SELECT id, revision FROM chat_row WHERE origin = 'greeting'
				 ORDER BY position DESC, id DESC LIMIT 1`).Scan(&greetID, &greetRev)
			if gerr != nil && !errors.Is(gerr, storage.ErrNoRows) {
				return gerr
			}
			if gerr == nil {
				if _, err := m.editRowTx(ctx, tx, greetID, greetRev, newText, now); err != nil {
					return err
				}
				greetingEditedID = greetID
			} else {
				pos, err := m.alloc.Next(ctx, tx, reserved)
				if err != nil {
					return err
				}
				greeting := Row{
					ID:        library.NewID(),
					Position:  pos,
					Role:      "assistant",
					Author:    nextUniverse.DisplayName,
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
	m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeSettings})
	return out, nil
}
