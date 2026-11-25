package scroll

import (
	"context"
	"encoding/json"
	"errors"
	"sort"
	"strings"

	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/lorebooks"
	"chronicles-decree/server/src/macros"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/tokenizer"
)

// partyConfigView is the subset of party.config the payload needs
// (scroll cannot import chat).
type partyConfigView struct {
	Enabled *bool `json:"enabled"`
}

// partyParticipants loads enabled, resolvable NPC members in id order.
func (m *Manager) partyParticipants(ctx context.Context, chatID int64) ([]character.Participant, error) {
	if m.characters == nil {
		return nil, nil
	}
	roster, err := m.store.ListPartyMembers(ctx, chatID)
	if err != nil {
		return nil, err
	}
	participants := make([]character.Participant, 0, len(roster))
	for _, p := range roster {
		if p.ID == 0 || p.Persona < 1 {
			continue
		}
		var cfg partyConfigView
		if strings.TrimSpace(p.Config) != "" {
			_ = json.Unmarshal([]byte(p.Config), &cfg) // tolerate bad blobs
		}
		if cfg.Enabled != nil && !*cfg.Enabled {
			continue
		}
		ch, err := m.characters.Get(ctx, p.Persona)
		if errors.Is(err, storage.ErrNotFound) {
			continue // dangling persona: skip
		}
		if err != nil {
			return nil, err
		}
		participants = append(participants, character.Participant{Character: ch})
	}
	return participants, nil
}

// chatUserName resolves the chat define name: the user-row persona's display
// name when one is selected, else the profile name. This keeps "The user is
// ..." consistent with the {{user}} macro.
func (m *Manager) chatUserName(ctx context.Context, chatID int64, fallback string) string {
	if m.characters == nil {
		return fallback
	}
	rows, err := m.store.ListPartyMembers(ctx, chatID)
	if err != nil {
		return fallback
	}
	for _, row := range rows {
		if row.ID != 0 || row.Persona < 1 {
			continue
		}
		ch, err := m.characters.Get(ctx, row.Persona)
		if err != nil {
			return fallback
		}
		if name := strings.TrimSpace(identity.DisplayName(ch.Name)); name != "" {
			return name
		}
		return fallback
	}
	return fallback
}

// partyCastBlock renders the consolidated "# Party" participant block.
// Normal generation uses names only; descriptions/notes are character
// lorebook entries in the reference blocks.
func (m *Manager) partyCastBlock(ctx context.Context, chatID int64, counter tokenizer.Counter) (*Block, error) {
	participants, err := m.partyParticipants(ctx, chatID)
	if err != nil || len(participants) == 0 {
		return nil, err
	}
	text := character.RenderPartyNames(participants)
	if text == "" {
		return nil, nil
	}
	return &Block{
		Section: SectionStatic, Source: SourcePartyCast, Name: "party",
		Role: "system", Text: text, Tokens: count(counter, text),
	}, nil
}

// loadLoreEntries assembles the engine's entry set through the unified
// manager: chat + universe + global + user + character sheets.
func (m *Manager) loadLoreEntries(ctx context.Context, chatID int64) ([]lorebooks.Entry, error) {
	var entries []lorebooks.Entry
	if m.lorebooks != nil {
		resolved, err := m.lorebooks.ResolveChat(ctx, chatID)
		if err != nil {
			return nil, err
		}
		entries = resolved
	}
	// Universe-authored entries name their own card via {{self}}.
	if m.universes != nil {
		if settings, err := m.store.GetUniverseSettings(ctx, chatID); err == nil {
			if card, ok := m.universes.Get(settings[chatsettings.Universe]); ok {
				self := identity.DisplayName(card.Name)
				for i := range entries {
					if entries[i].Home == lorebooks.HomeUniverse {
						entries[i].Description = macros.ExpandSelf(entries[i].Description, self)
						entries[i].Compressed = macros.ExpandSelf(entries[i].Compressed, self)
						entries[i].Keywords = expandKeywords(entries[i].Keywords, self)
					}
				}
			}
		}
	}
	notes, err := m.characterNoteEntries(ctx, chatID)
	if err != nil {
		return nil, err
	}
	return append(entries, notes...), nil
}

// characterNoteEntries turns each active character sheet into its required
// description/notes entries plus optional extra entries. They use the normal
// lorebook home/tag/placement pipeline (G5).
func (m *Manager) characterNoteEntries(ctx context.Context, chatID int64) ([]lorebooks.Entry, error) {
	if m.characters == nil {
		return nil, nil
	}
	rows, err := m.store.ListPartyMembers(ctx, chatID)
	if err != nil {
		return nil, err
	}
	sources := make([]character.Character, 0, len(rows))
	seen := make(map[int64]bool, len(rows))
	for _, row := range rows {
		if row.Persona < 1 || seen[row.Persona] {
			continue
		}
		if row.ID > 0 {
			var cfg partyConfigView
			if strings.TrimSpace(row.Config) != "" {
				_ = json.Unmarshal([]byte(row.Config), &cfg)
			}
			if cfg.Enabled != nil && !*cfg.Enabled {
				continue
			}
		}
		ch, err := m.characters.Get(ctx, row.Persona)
		if errors.Is(err, storage.ErrNotFound) {
			continue // dangling persona
		}
		if err != nil {
			return nil, err
		}
		seen[row.Persona] = true
		sources = append(sources, ch)
	}
	sort.SliceStable(sources, func(i, j int) bool { return sources[i].ID < sources[j].ID })

	var entries []lorebooks.Entry
	var nextID int64 = 1
	add := func(name, prefix, body string, spec lorebooks.Spec, self string) {
		body = strings.TrimSpace(body)
		if body == "" {
			return
		}
		// The entity prefix and {{self}} apply to whichever rendering wins, so
		// an accepted compressed form reads like the original.
		spec.Description = prefix + macros.ExpandSelf(body, self)
		if c := strings.TrimSpace(spec.Compressed); c != "" {
			spec.Compressed = prefix + macros.ExpandSelf(c, self)
		}
		if spec.Match == nil {
			spec.Match = &lorebooks.MatchSpec{}
		}
		spec.Match.Keyword = expandKeywordList(spec.Match.Keyword, self)
		entry, err := spec.Normalize(name)
		if err != nil {
			return // bad stored data must not break a prompt
		}
		entry.Home = lorebooks.HomeCharacter
		entry.ID = nextID
		nextID++
		entries = append(entries, entry)
	}
	for _, ch := range sources {
		display := identity.DisplayName(ch.Name)
		if text := strings.TrimSpace(ch.Description.Content); text != "" {
			add(display+" description", display+":\n", text, ch.Description.Spec(), display)
		}
		if text := strings.TrimSpace(ch.Notes.Content); text != "" {
			add(display+" notes", display+":\n", text, ch.Notes.Spec(), display)
		}
		names := make([]string, 0, len(ch.Entries))
		for name := range ch.Entries {
			names = append(names, name)
		}
		sort.Strings(names)
		for _, name := range names {
			add(display+": "+name, display+" / "+name+":\n", ch.Entries[name].Description, ch.Entries[name], display)
		}
	}
	return entries, nil
}

// expandKeywordList resolves {{self}} inside keyword lists so authored
// defaults (notably character notes) match the owning entity's name.
func expandKeywordList(keyword *lorebooks.Keyword, self string) *lorebooks.Keyword {
	if keyword == nil || len(keyword.List) == 0 {
		return keyword
	}
	return &lorebooks.Keyword{List: expandKeywords(keyword.List, self), Fuzzy: keyword.Fuzzy}
}

func expandKeywords(list []string, self string) []string {
	if len(list) == 0 {
		return list
	}
	out := make([]string, len(list))
	for i, item := range list {
		out[i] = strings.TrimSpace(macros.ExpandSelf(item, self))
	}
	return out
}
