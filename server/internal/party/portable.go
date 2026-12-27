package party

import (
	"context"
	"fmt"
	"slices"
	"strconv"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// WithoutConnections returns the roster with every connection reference
// removed, for a file that leaves this profile.
func WithoutConnections(p Party) Party { return KeepConnections(p, nil) }

// KeepConnections returns the roster with only the connection references that
// keep accepts; nil accepts none.
func KeepConnections(p Party, keep func(id string) bool) Party {
	if keep == nil {
		keep = func(string) bool { return false }
	}
	p.Members = slices.Clone(p.Members)
	for i := range p.Members {
		mem := &p.Members[i]
		if !keep(mem.ConnectionID) {
			mem.ConnectionID = ""
		}
		overrides := make(map[string]any, len(mem.Overrides))
		for key, value := range mem.Overrides {
			id, _ := value.(string)
			if !slices.Contains(connectionOverrideKeys, key) || keep(id) {
				overrides[key] = value
			}
		}
		mem.Overrides = overrides
	}
	return p
}

// ImportTx writes an exported roster into a new chat. Member ids stay, since
// rows name their speaker by id; ids in used are never handed out again. A
// character this profile does not have is dropped and returned as missing, and
// so is a connection that keepConnection does not accept (nil accepts none).
func (m *Manager) ImportTx(ctx context.Context, tx storage.Tx, p Party, used []string, keepConnection func(id string) bool) (missing []string, err error) {
	p = KeepConnections(p, keepConnection)
	now := m.nowMs()
	keep := func(name string, characterID *string) error {
		if *characterID == "" {
			return nil
		}
		_, err := m.resolveCharacterForWrite(ctx, *characterID)
		if apperr.Is(err, apperr.CodeValidation) {
			missing = append(missing, fmt.Sprintf("character %q for party member %q", *characterID, name))
			*characterID = ""
			return nil
		}
		return err
	}
	if err := keep(p.User.Name, &p.User.CharacterID); err != nil {
		return nil, err
	}
	in := PutInput{
		User:             UserInput{Name: p.User.Name, CharacterID: p.User.CharacterID},
		Fallback:         p.Fallback,
		Order:            p.Order,
		ResponseMode:     p.ResponseMode,
		UniverseReaction: p.UniverseReaction,
	}
	// The roster check accepts only known ids, so the file's members are given
	// to it as already present.
	lp := loadedParty{}
	for _, mem := range p.Members {
		if seq, err := strconv.ParseInt(mem.ID, 10, 32); err != nil || seq < 1 || strconv.FormatInt(seq, 10) != mem.ID {
			return nil, apperr.Validation("invalid party roster", "members: invalid id "+mem.ID)
		}
		if err := keep(mem.Name, &mem.CharacterID); err != nil {
			return nil, err
		}
		used = append(used, mem.ID)
		lp.NPCs = append(lp.NPCs, storedMember{Member: Member{ID: mem.ID, CreatedAt: now}})
		in.Members = append(in.Members, MemberInput{
			ID: mem.ID, Name: mem.Name, CharacterID: mem.CharacterID, ConnectionID: mem.ConnectionID,
			Enabled: &mem.Enabled, Present: &mem.Present,
			TriggerMode: mem.TriggerMode, Triggers: mem.Triggers,
			Toggles: mem.Toggles, ToggleState: mem.ToggleState,
			MatchTurns: &mem.MatchTurns, Fuzzy: &mem.Fuzzy, WordOrder: &mem.WordOrder, Cooldown: &mem.Cooldown,
			Overrides: mem.Overrides,
		})
	}
	next := int64(1)
	for _, id := range used {
		if seq, err := strconv.ParseInt(id, 10, 32); err == nil && seq >= next {
			next = seq + 1
		}
	}
	lp.State.NextMemberSeq = next
	plan, err := m.planPut(ctx, lp, in, now)
	if err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx,
		`INSERT INTO party_state (id, next_member_seq, fallback, order_mode, response_mode,
		                          universe_reaction, created_at, updated_at, revision)
		 VALUES (1, ?, ?, ?, ?, ?, ?, ?, 1)`,
		plan.NextMemberSeq, plan.Fallback, plan.Order, plan.ResponseMode, plan.UniverseReaction, now, now); err != nil {
		return nil, err
	}
	if err := insertMemberTx(ctx, tx, 0, plan.User.Member); err != nil {
		return nil, err
	}
	for _, mp := range plan.Members {
		if err := insertMemberTx(ctx, tx, mp.Position, mp.Member); err != nil {
			return nil, err
		}
	}
	return missing, nil
}
