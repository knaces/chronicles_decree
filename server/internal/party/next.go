package party

import (
	"context"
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
)

// NextSpeaker is who writes next in a party chat. MemberID is empty when
// nobody has anything to add to the newest message.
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
func pickNext(rows []chat.Row, roster []speaker, passed map[string]string) string {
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
	if best < 0 {
		return ""
	}
	return roster[best].id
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
// character are never picked. It writes nothing.
func (m *Manager) Next(ctx context.Context, chatID string, rows []chat.Row, passed map[string]string) (NextSpeaker, error) {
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
	out := NextSpeaker{AfterRowID: rows[len(rows)-1].ID, MemberID: pickNext(rows, roster, passed)}
	for _, s := range roster {
		if s.id == out.MemberID {
			out.Name = s.name
		}
	}
	return out, nil
}
