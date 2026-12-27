package party

import (
	"context"
	"fmt"
	"hash/fnv"
	"math/rand"
	"slices"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/lore"
)

// Settings of a party chat (chat.TypeParty). The windows that show the chat
// run it, so the server only keeps these.
const (
	// SettingChatPace weighs the reading time a reply gets before the next one.
	SettingChatPace = "party.chat.pace"
	// SettingChatWaitForMe lets one member reply, then waits for the user.
	SettingChatWaitForMe = "party.chat.wait_for_me"
	// SettingChatReplyLimit is how many replies follow the user at most.
	SettingChatReplyLimit = "party.chat.reply_limit"
	// SettingChatCutOnPause has Pause stop the reply being written.
	SettingChatCutOnPause = "party.chat.cut_on_pause"
	// SettingChatWorld lets the universe take turns of its own.
	SettingChatWorld = "party.chat.world"
	// SettingChatWorldTriggers says when: trigger tokens of a member, of the
	// kinds keyword, turn (messages since its last turn, whatever the basis),
	// and probability (rolled once per message). Unset is every six messages.
	SettingChatWorldTriggers = "party.chat.world_triggers"
)

// WorldID stands for the universe where a party chat names who writes next.
const WorldID = "world"

const defaultWorldEvery = 6

// NextSpeaker is who writes next in a party chat. MemberID is empty when
// nobody has anything to add to the newest message, and WorldID for the
// universe.
type NextSpeaker struct {
	AfterRowID string
	MemberID   string
	Name       string
}

// speaker is one member who may be picked.
type speaker struct {
	id, name string
}

// pickNext picks who answers the newest of rows. roster is every member who may
// speak, in order; passed maps a member to the message it last had nothing to
// say to, which counts as its turn there. In order:
//
//  1. members named in the user's latest message who had no turn since;
//  2. a member who waited longer than a full round, so that members who keep
//     naming each other cannot shut out the rest;
//  3. members named in the newest message;
//  4. everyone.
//
// Among several, the one who waited longest is picked. The author of the
// newest message and members who passed on it are never picked.
//
// world says whether the universe wants this turn. It then goes before
// everyone but the members the user named.
func pickNext(rows []chat.Row, roster []speaker, passed map[string]string, world bool) string {
	if len(rows) == 0 {
		return ""
	}
	newest := len(rows) - 1
	last := make(map[string]int, len(roster)) // member -> index of its last turn
	at := make(map[string]int, len(rows))
	userAt := -1
	for i, row := range rows {
		at[row.ID] = i
		if row.Role == "user" {
			userAt = i
		} else if row.MemberID != "" {
			last[row.MemberID] = i + 1
		}
	}
	for id, rowID := range passed {
		if i, ok := at[rowID]; ok {
			last[id] = max(last[id], i+1)
		}
	}
	names := make([]string, len(roster))
	for i, s := range roster {
		names[i] = s.name
	}
	var byUser []bool
	if userAt >= 0 {
		byUser = namedByUser(rows[userAt].Text, names)
	}
	named := lore.NamesIn(rows[newest].Text, names)

	best, bestRank := -1, 0
	for i, s := range roster {
		turn := last[s.id]
		if turn == newest+1 {
			continue // wrote or passed on the newest message
		}
		rank := 1
		switch {
		case byUser != nil && byUser[i] && turn <= userAt:
			rank = 4
		case len(rows)-turn > len(roster):
			rank = 3
		case named[i]:
			rank = 2
		}
		if best < 0 || rank > bestRank || rank == bestRank && turn < last[roster[best].id] {
			best, bestRank = i, rank
		}
	}
	if world && bestRank < 4 {
		return WorldID
	}
	if best < 0 {
		return ""
	}
	return roster[best].id
}

// worldWants reports whether the universe takes the turn after the newest of
// rows. It leaves room for a round of the members (at least two messages)
// between its turns, so it cannot crowd them out.
func worldWants(rows []chat.Row, members int, passed map[string]string, triggers []string) bool {
	newest := rows[len(rows)-1]
	if passed[WorldID] == newest.ID {
		return false
	}
	since := len(rows)
	for i := len(rows) - 1; i >= 0; i-- {
		if rows[i].Origin == "universe" || rows[i].ID == passed[WorldID] {
			since = len(rows) - 1 - i
			if since < max(2, members) {
				return false
			}
			break
		}
	}
	for _, token := range triggers {
		parsed, err := parseTriggerToken(token)
		if err != nil {
			continue
		}
		switch parsed.kind {
		case triggerTurn:
			if since >= parsed.every {
				return true
			}
		case triggerKeyword:
			story := lore.Context{Chat: []lore.Turn{{Role: newest.Role, Text: newest.Text}}}
			if len(lore.Evaluate([]lore.Entry{Member{ID: WorldID, Fuzzy: true}.loreEntry(parsed.keywords)}, story, nil)) > 0 {
				return true
			}
		case triggerProbability:
			// The same message always rolls the same, however often it is asked.
			h := fnv.New64a()
			_, _ = h.Write([]byte(newest.ID))
			if rand.New(rand.NewSource(int64(h.Sum64()))).Float64() < parsed.chance {
				return true
			}
		}
	}
	return false
}

func worldTriggers(values map[string]any) []string {
	if on, _ := values[SettingChatWorld].(bool); !on {
		return nil
	}
	if triggers := settingStrings(values[SettingChatWorldTriggers]); triggers != nil {
		return triggers
	}
	return []string{fmt.Sprintf("turn:any:%d", defaultWorldEvery)}
}

// settingStrings reads a string list as parsed or as decoded from storage.
func settingStrings(value any) []string {
	switch list := value.(type) {
	case []string:
		return list
	case []any:
		out := make([]string, 0, len(list))
		for _, item := range list {
			if s, ok := item.(string); ok {
				out = append(out, s)
			}
		}
		return out
	}
	return nil
}

// namedByUser is lore.NamesIn for what the user typed, who may not bother with
// capitals: when no name matches as written, letter case is ignored.
func namedByUser(text string, names []string) []bool {
	found := lore.NamesIn(text, names)
	if slices.Contains(found, true) {
		return found
	}
	upper := make([]string, len(names))
	for i, name := range names {
		upper[i] = strings.ToUpper(name)
	}
	return lore.NamesIn(strings.ToUpper(text), upper)
}

// Next picks who writes next in a party chat. A muted member and one without a
// character are never picked; values are the chat's settings. It writes nothing.
func (m *Manager) Next(ctx context.Context, chatID string, values map[string]any, rows []chat.Row, passed map[string]string) (NextSpeaker, error) {
	if len(rows) == 0 {
		return NextSpeaker{}, apperr.New(apperr.CodeGenerateRequired, "there is nothing to reply to yet", nil)
	}
	p, err := m.loadRoster(ctx, chatID)
	if err != nil {
		return NextSpeaker{}, err
	}
	var roster []speaker
	for _, mem := range p.Members {
		if !mem.Enabled {
			continue
		}
		ok, err := m.resolvable(ctx, mem)
		if err != nil {
			return NextSpeaker{}, err
		}
		if !ok {
			continue
		}
		name, err := m.resolvePromptName(ctx, mem.Name, mem.CharacterID)
		if err != nil {
			return NextSpeaker{}, err
		}
		roster = append(roster, speaker{id: mem.ID, name: name})
	}
	out := NextSpeaker{AfterRowID: rows[len(rows)-1].ID, MemberID: pickNext(rows, roster, passed, len(roster) > 0 && worldWants(rows, len(roster), passed, worldTriggers(values)))}
	for _, s := range roster {
		if s.id == out.MemberID {
			out.Name = s.name
		}
	}
	return out, nil
}

// SelectWorld is the selection of one turn of the universe in a party chat. It
// names every member, since the universe must not write for any of them.
func (m *Manager) SelectWorld(ctx context.Context, chatID string) (Selection, error) {
	p, err := m.loadRoster(ctx, chatID)
	if err != nil {
		return Selection{}, err
	}
	if len(p.Members) == 0 {
		return Selection{}, apperr.Validation("the party has no members", "world")
	}
	return Selection{
		ResponseMode: ResponseParallel, UniverseMode: UniverseReactionGrouped,
		Reacting: p.Members, PresenceChanges: map[string]bool{},
	}, nil
}
