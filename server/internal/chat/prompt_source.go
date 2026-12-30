package chat

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strconv"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/macros"
	"chronicles-decree/server/internal/pictures"
	"chronicles-decree/server/internal/regex"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
	vals "chronicles-decree/server/internal/values"
)

// PromptProfileData is the profile-owned prompt input resolved by the space
// composition for one chat settings/roster view.
type PromptProfileData struct {
	Card       *scroll.Card
	Scenario   *scroll.Scenario
	Characters map[string]scroll.CharacterSheet
	Promptbook []scroll.PromptbookEntry
	// ProfileLore carries profile-scope lore entries in the order the space
	// composition resolves them; Snapshot appends them to Snapshot.ChatLore
	// after chat G1 entries without reordering or rewriting fields.
	ProfileLore         []lore.Entry
	Scroll              scroll.ScrollSettings
	ActionWriter        string
	ExpressionWriter    string
	Expressions         []scroll.SpeakerExpressions
	ImageModel          string
	COTInstruction      string
	FinalInstruction    string
	FinalRole           string
	ContinueInstruction string
	DraftInstruction    string
	PartyPrompts        scroll.PartyPrompts
	UniversePrompts     scroll.UniversePrompts
	ImagePrompts        scroll.ImagePrompts
	CardRules           regex.RuleSet
	ProfileRules        regex.RuleSet
	RequestRuleRevision string
}

// PromptSourceDeps are the injected cross-domain readers used by PromptSource.
// PartyRoster and ExtensionSnapshot run inside the chat read transaction; a
// nil PartyRoster yields an empty roster and a nil ExtensionSnapshot callback
// leaves Snapshot.Extensions nil. ResolveProfile is required.
type PromptSourceDeps struct {
	PartyRoster    func(ctx context.Context, tx storage.Tx) (scroll.PartyRoster, error)
	ResolveProfile func(ctx context.Context, settings map[string]any, roster scroll.PartyRoster) (PromptProfileData, error)
	// ResolveRules returns only the parts of ResolveProfile that regex rules
	// need: the card and profile sets, the card name and the roster sheets.
	ResolveRules      func(ctx context.Context, settings map[string]any, roster scroll.PartyRoster) (PromptProfileData, error)
	ExtensionSnapshot func(ctx context.Context, tx storage.Tx, settings map[string]any) (*scroll.ExtensionSnapshot, error)
	// Galleries reads the galleries of a chat in a transaction of its own, after
	// the snapshot and only when a card asks for them.
	Galleries func(ctx context.Context, chatID, character string) ([]pictures.Gallery, error)
	// Music reads the moods of a chat's music the same way.
	Music func(ctx context.Context, chatID string) (moods []string, now string, err error)
	// TurnOrder lists the characters of a party chat by who should speak next.
	// Without it their rules keep the party order.
	TurnOrder func(ctx context.Context, tx storage.Tx, settings map[string]any, rows []Row, characters map[string]scroll.CharacterSheet) ([]string, error)
}

// PromptSource implements scroll.PromptSource over one chat's committed state.
// Snapshot opens exactly one chat read session/transaction and performs all
// chat-tier reads plus the injected tx-scoped roster/extension reads inside it.
type PromptSource struct {
	manager *Manager
	deps    PromptSourceDeps
}

var _ scroll.PromptSource = (*PromptSource)(nil)

// NewPromptSource builds a PromptSource over manager and the injected deps.
func NewPromptSource(manager *Manager, deps PromptSourceDeps) *PromptSource {
	return &PromptSource{manager: manager, deps: deps}
}

// Snapshot returns the read-only prompt input for chatID from committed rows,
// chat settings, chat G1 lore plus profile lore carried by the resolver, the
// party roster, resolved profile data, and the extension snapshot. System
// rows are stored/searchable chat data and, like rows hidden by the user, are
// excluded from prompt rows, LastCommittedRowID, and row activity; settings
// activity still counts. It reads the settings row once, never reads the uncommitted tail, and
// performs no writes. A nil source/manager/profile resolver returns
// apperr.Internal.
func (s *PromptSource) Snapshot(ctx context.Context, chatID string) (scroll.Snapshot, error) {
	return s.SnapshotWithout(ctx, chatID, nil)
}

// errDiscard ends a transaction whose changes only served a read.
var errDiscard = errors.New("discard")

// SnapshotWithout is Snapshot as if the given rows were not there: neither
// their text nor the values their replies stored. The chat itself is unchanged.
func (s *PromptSource) SnapshotWithout(ctx context.Context, chatID string, rowIDs []string) (scroll.Snapshot, error) {
	if s == nil || s.manager == nil || s.manager.store == nil || s.manager.profileDB == nil {
		return scroll.Snapshot{}, apperr.Internal(errors.New("chat prompt source: manager is required"))
	}
	if s.deps.ResolveProfile == nil {
		return scroll.Snapshot{}, apperr.Internal(errors.New("chat prompt source: profile resolver is required"))
	}
	if ctx == nil {
		ctx = context.Background()
	}

	var out scroll.Snapshot
	read := func(tx storage.Tx) error {
		rows, err := s.manager.listAllRowsTx(ctx, tx)
		if err != nil {
			return err
		}
		settingsRow, err := readSettingsRowTx(ctx, tx)
		if err != nil {
			return err
		}
		settingsValues, err := decodeSettingsMap(settingsRow.dataJSON)
		if err != nil {
			return err
		}
		loreViews, err := s.manager.ChatLoreEntriesTx(ctx, tx)
		if err != nil {
			return err
		}
		if LorebookOff(settingsValues, LorebookToggleChat) {
			loreViews = nil
		}
		notes, err := s.manager.listNotesTx(ctx, tx)
		if err != nil {
			return err
		}
		var roster scroll.PartyRoster
		if s.deps.PartyRoster != nil {
			roster, err = s.deps.PartyRoster(ctx, tx)
			if err != nil {
				return err
			}
		}
		profileData, err := s.deps.ResolveProfile(ctx, settingsValues, roster)
		if err != nil {
			return err
		}
		var extensions *scroll.ExtensionSnapshot
		if s.deps.ExtensionSnapshot != nil {
			extensions, err = s.deps.ExtensionSnapshot(ctx, tx, settingsValues)
			if err != nil {
				return err
			}
			if extensions != nil && s.deps.Galleries != nil {
				extensions.Galleries = func(character string) ([]pictures.Gallery, error) {
					return s.deps.Galleries(ctx, chatID, character)
				}
			}
			if extensions != nil && s.deps.Music != nil {
				extensions.Music = func() ([]string, string, error) { return s.deps.Music(ctx, chatID) }
			}
		}

		if IsPartyChat(settingsValues) && s.deps.TurnOrder != nil {
			// Everyone takes turns here, so the turn order decides; in a
			// narrative the party order does.
			before := slices.DeleteFunc(slices.Clone(rows), func(r Row) bool { return slices.Contains(rowIDs, r.ID) })
			order, err := s.deps.TurnOrder(ctx, tx, settingsValues, before, profileData.Characters)
			if err != nil {
				return err
			}
			profileData.ProfileRules = profileData.ProfileRules.InTurnOrder(order)
		}

		// Numbered before any row is left out, as the chat shows them.
		deriveRows(rows)
		scrollRows := make([]scroll.Row, 0, len(rows))
		lastCommittedRowID := ""
		for _, r := range rows {
			if r.Role == "system" {
				// Non-message system rows are chat data, never prompt history.
				continue
			}
			if slices.Contains(rowIDs, r.ID) {
				continue
			}
			if r.Meta.Hidden {
				// The user left this message out of every prompt.
				scrollRows = append(scrollRows, renameRows(r)...)
				continue
			}
			member := r.MemberID
			if r.Origin == "universe" {
				// Whom the reaction answers. The words are the universe's.
				member = ""
			}
			speaker := ""
			if member != "" && r.Role != "user" {
				speaker = r.Author
			}
			scrollRows = append(scrollRows, scroll.Row{
				ID:              r.ID,
				Position:        int(r.Position),
				Turn:            r.TurnOrdinal,
				Role:            r.Role,
				Text:            r.Text,
				Member:          member,
				Speaker:         speaker,
				Origin:          r.Origin,
				Summary:         r.Summary,
				CompressedText:  r.CompressedText,
				CompressedAt:    r.CompressedAt,
				CompressedModel: r.CompressedModel,
				Choices:         r.Meta.Choices,
			})
			scrollRows = append(scrollRows, renameRows(r)...)
			lastCommittedRowID = r.ID
		}

		chatSettings := mapPromptChatSettings(settingsValues)
		chatSettings.UserDisplayName = promptUserDisplayName(roster, profileData.Characters)
		if profileData.Card != nil {
			chatSettings.UniverseDisplayName = profileData.Card.Name
		}
		chatLore := mapChatLoreEntries(loreViews, roster, profileData.Characters)
		if len(profileData.ProfileLore) > 0 {
			combined := make([]lore.Entry, 0, len(chatLore)+len(profileData.ProfileLore))
			combined = append(combined, chatLore...)
			combined = append(combined, profileData.ProfileLore...)
			chatLore = combined
		}

		numberNotes(chatLore, notes)

		out = scroll.Snapshot{
			Rows:                scrollRows,
			Settings:            chatSettings,
			ChatLore:            chatLore,
			Party:               roster,
			Card:                profileData.Card,
			Scenario:            profileData.Scenario,
			Characters:          profileData.Characters,
			Promptbook:          profileData.Promptbook,
			Extensions:          extensions,
			Scroll:              profileData.Scroll,
			ActionWriter:        profileData.ActionWriter,
			ExpressionWriter:    profileData.ExpressionWriter,
			Expressions:         profileData.Expressions,
			ImageModel:          profileData.ImageModel,
			COTInstruction:      profileData.COTInstruction,
			FinalInstruction:    profileData.FinalInstruction,
			FinalRole:           profileData.FinalRole,
			ContinueInstruction: profileData.ContinueInstruction,
			DraftInstruction:    profileData.DraftInstruction,
			PartyPrompts:        profileData.PartyPrompts,
			UniversePrompts:     profileData.UniversePrompts,
			ImagePrompts:        profileData.ImagePrompts,
			CardRules:           profileData.CardRules,
			ProfileRules:        profileData.ProfileRules,
			RequestRuleRevision: profileData.RequestRuleRevision,
			LastCommittedRowID:  lastCommittedRowID,
		}
		return nil
	}
	var err error
	if len(rowIDs) == 0 {
		err = s.manager.ReadTx(ctx, chatID, read)
	} else {
		// The owner of the values takes them back, and the transaction ends
		// without keeping that.
		err = s.manager.WriteTx(ctx, chatID, func(tx storage.Tx) error {
			if err := s.manager.rowsGoneTx(ctx, tx, rowIDs); err != nil {
				return err
			}
			if err := read(tx); err != nil {
				return err
			}
			return errDiscard
		})
		if errors.Is(err, errDiscard) {
			err = nil
		}
	}
	if err != nil {
		return scroll.Snapshot{}, err
	}
	return out, nil
}

// DisplayRules compiles the chat's effective regex rules for showing text, and
// names the character of each party member; the user's stands under "" too. It
// reads the settings row and roster, never the chat rows, so a client may call
// it while a reply streams.
func (s *PromptSource) DisplayRules(ctx context.Context, chatID string) (*regex.Engine, map[string]string, error) {
	characters := map[string]string{}
	if s == nil || s.manager == nil || s.deps.ResolveRules == nil {
		return nil, nil, apperr.Internal(errors.New("chat prompt source: rule resolver is required"))
	}
	var engine *regex.Engine
	err := s.manager.ReadTx(ctx, chatID, func(tx storage.Tx) error {
		settingsRow, err := readSettingsRowTx(ctx, tx)
		if err != nil {
			return err
		}
		settings, err := decodeSettingsMap(settingsRow.dataJSON)
		if err != nil {
			return err
		}
		var roster scroll.PartyRoster
		if s.deps.PartyRoster != nil {
			if roster, err = s.deps.PartyRoster(ctx, tx); err != nil {
				return err
			}
		}
		for _, member := range roster.Members {
			characters[member.ID] = member.CharacterID
			if member.IsUser {
				characters[""] = member.CharacterID
			}
		}
		data, err := s.deps.ResolveRules(ctx, settings, roster)
		if err != nil {
			return err
		}
		self := ""
		if data.Card != nil {
			self = data.Card.Name
		}
		engine, _ = regex.CompileScoped(data.CardRules, data.ProfileRules,
			promptUserDisplayName(roster, data.Characters), self)
		return nil
	})
	return engine, characters, err
}

// promptUserDisplayName derives the user display name from the party roster's
// user row, falling back to the user character sheet name and then to
// macros.DefaultUserName, so {{user}} always names someone.
func promptUserDisplayName(roster scroll.PartyRoster, characters map[string]scroll.CharacterSheet) string {
	for _, member := range roster.Members {
		if !member.IsUser {
			continue
		}
		if name := strings.TrimSpace(member.Name); name != "" {
			return name
		}
		if sheet, ok := characters[member.CharacterID]; ok {
			if name := strings.TrimSpace(sheet.Name); name != "" {
				return name
			}
		}
		break
	}
	return macros.DefaultUserName
}

// numberNotes gives each starred entry its place among the notes, so the
// prompt lists them in the order the user set.
func numberNotes(entries []lore.Entry, notes []StarredEntry) {
	places := make(map[string]int, len(notes))
	for i, n := range notes {
		prefix := "chat:"
		switch n.BookScope {
		case "profile":
			prefix = "book:"
		case "universe":
			prefix = "card:"
		case "character":
			prefix = CharacterLoreRef(n.LorebookID, "")
		}
		places[prefix+n.EntryID] = i + 1
	}
	for i := range entries {
		entries[i].Note = places[entries[i].Ref]
	}
}

// mapChatLoreEntries leaves out what is about a character who is not in the
// party; the rest of those entries read like the character's own.
func mapChatLoreEntries(views []LoreEntryView, roster scroll.PartyRoster, sheets map[string]scroll.CharacterSheet) []lore.Entry {
	out := make([]lore.Entry, 0, len(views))
	for _, view := range views {
		var spec lore.Spec
		if err := json.Unmarshal(view.Spec, &spec); err != nil {
			// Malformed stored specs are skipped; a snapshot never fails on one.
			continue
		}
		entry, err := lore.Normalize(view.Key, spec)
		if err != nil {
			continue
		}
		entry.Home = view.Home
		entry.ID = strconv.FormatInt(view.ID, 10)
		entry.Ref = view.Ref
		if entry.Owner = view.Owner; entry.Owner != "" {
			at := slices.IndexFunc(roster.Members, func(m scroll.PartyMember) bool { return m.CharacterID == entry.Owner })
			if at < 0 {
				continue
			}
			name := strings.TrimSpace(sheets[entry.Owner].Name)
			if name == "" {
				name = roster.Members[at].Name
			}
			entry.Self, entry.Character = name, name
		}
		out = append(out, entry)
	}
	return out
}

func mapPromptChatSettings(values map[string]any) scroll.ChatSettings {
	out := scroll.ChatSettings{
		ActionsDBEnabled: true,
	}
	if IsPartyChat(values) {
		out.Grouping = scroll.GroupingMessages
	}
	if v, ok := values[SettingTogglesInstructions]; ok {
		if m, ok := settingBoolMap(v); ok {
			out.InstructionToggles = m
		}
	}
	if v, ok := values[SettingTogglesPromptbook]; ok {
		if m, ok := settingBoolMap(v); ok {
			out.PromptbookToggles = m
		}
	}
	if v, ok := values[SettingPromptbookRefs]; ok {
		if list := vals.StringSliceValue(v); list != nil {
			out.PromptbookRefs = list
		}
	}
	if v, ok := values[SettingRegexDisabled]; ok {
		if list := vals.StringSliceValue(v); list != nil {
			out.RegexDisabled = list
		}
	}
	if v, ok := values[SettingActionsDB]; ok {
		if b, ok := v.(bool); ok {
			out.ActionsDBEnabled = b
		}
	}
	if v, ok := values[SettingConnectionID]; ok {
		if s, ok := v.(string); ok {
			out.ConnectionID = strings.TrimSpace(s)
		}
	}
	return out
}

func settingBoolMap(v any) (map[string]bool, bool) {
	switch m := v.(type) {
	case map[string]bool:
		out := make(map[string]bool, len(m))
		for k, b := range m {
			out[k] = b
		}
		return out, true
	case map[string]any:
		out := make(map[string]bool, len(m))
		for k, raw := range m {
			b, ok := raw.(bool)
			if !ok {
				return nil, false
			}
			out[k] = b
		}
		return out, true
	default:
		return nil, false
	}
}
