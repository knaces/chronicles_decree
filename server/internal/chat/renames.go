package chat

import (
	"context"
	"slices"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

// Rename is a line of the story after the message that holds it: from here on a
// party member goes by another name. The replies before it keep the old one,
// and prompts hold the line where the chat shows it.
type Rename struct {
	MemberID string `json:"member_id"`
	From     string `json:"from"`
	To       string `json:"to"`
}

// Text is the line as the chat shows it and a prompt holds it.
func (r Rename) Text() string { return r.From + " is called " + r.To + " from now on." }

// mergeRenames adds later renames of one message to earlier ones: a member has
// one line, and a name that came back has none.
func mergeRenames(old, more []Rename) []Rename {
	out := slices.Clone(old)
	for _, r := range more {
		if i := slices.IndexFunc(out, func(o Rename) bool { return o.MemberID == r.MemberID }); i >= 0 {
			out[i].To = r.To
		} else {
			out = append(out, r)
		}
	}
	return slices.DeleteFunc(out, func(r Rename) bool { return r.From == r.To })
}

// writeRowMetaTx stores the metadata of a row whose text stays as it is.
func (m *Manager) writeRowMetaTx(ctx context.Context, tx storage.Tx, row Row) error {
	raw, err := encodeRowMeta(row)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `UPDATE chat_row SET meta_json = ?, updated_at = ?, revision = revision + 1 WHERE id = ?`,
		raw, m.nowMs(), row.ID)
	return err
}

func bySpeaker(r Row, memberID string) bool {
	return r.MemberID == memberID && r.Role != "user" && r.Origin != "universe"
}

// MemberRenamedTx writes a member's new name into the chat, inside the roster's
// transaction. With tell the newest message gets the line and the replies keep
// their names; without it every reply and line that says from is corrected. It
// returns the first row it changed, or "".
func (m *Manager) MemberRenamedTx(ctx context.Context, tx storage.Tx, memberID, from, to string, tell bool) (string, error) {
	rows, err := m.listAllRowsTx(ctx, tx)
	if err != nil || len(rows) == 0 {
		return "", err
	}
	if tell {
		last := rows[len(rows)-1]
		last.Meta.Renames = mergeRenames(last.Meta.Renames, []Rename{{memberID, from, to}})
		return last.ID, m.writeRowMetaTx(ctx, tx, last)
	}
	oldest := ""
	for _, row := range rows {
		changed := false
		if bySpeaker(row, memberID) && row.Author == from {
			row.Author, changed = to, true
		}
		lines := slices.Clone(row.Meta.Renames)
		for i := range lines {
			if lines[i].MemberID != memberID {
				continue
			}
			if lines[i].From == from {
				lines[i].From, changed = to, true
			}
			if lines[i].To == from {
				lines[i].To, changed = to, true
			}
		}
		if !changed {
			continue
		}
		row.Meta.Renames = mergeRenames(nil, lines)
		if err := m.writeRowMetaTx(ctx, tx, row); err != nil {
			return "", err
		}
		if oldest == "" {
			oldest = row.ID
		}
	}
	return oldest, nil
}

// MemberRenamed announces what MemberRenamedTx changed, after its transaction.
func (m *Manager) MemberRenamed(chatID, oldestRowID string) {
	if oldestRowID != "" {
		m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeEdited, OldestTouched: oldestRowID, RefID: oldestRowID})
	}
}

// DeleteRename takes one line out of the story and so undoes the rename: the
// replies after it, up to the member's next line, get the name from before it.
// Without a next line that is the member's name again.
func (m *Manager) DeleteRename(ctx context.Context, chatID, rowID, memberID string) (Row, error) {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return Row{}, err
	}
	defer sess.Release()
	if err := m.checkLiveAction(ctx, chatID); err != nil {
		return Row{}, err
	}
	var out Row
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		rows, err := m.listAllRowsTx(ctx, tx)
		if err != nil {
			return err
		}
		at := slices.IndexFunc(rows, func(r Row) bool { return r.ID == rowID })
		if at < 0 {
			return apperr.NotFound("chat row not found")
		}
		isLine := func(r Rename) bool { return r.MemberID == memberID }
		i := slices.IndexFunc(rows[at].Meta.Renames, isLine)
		if i < 0 {
			return apperr.NotFound("the line about the new name is no longer there")
		}
		line := rows[at].Meta.Renames[i]
		rows[at].Meta.Renames = slices.Delete(slices.Clone(rows[at].Meta.Renames), i, i+1)
		if err := m.writeRowMetaTx(ctx, tx, rows[at]); err != nil {
			return err
		}
		named := true
		for _, row := range rows[at+1:] {
			changed := false
			if bySpeaker(row, memberID) && row.Author == line.To {
				row.Author, changed = line.From, true
			}
			if n := slices.IndexFunc(row.Meta.Renames, isLine); n >= 0 {
				named, changed = false, true
				lines := slices.Clone(row.Meta.Renames)
				lines[n].From = line.From
				row.Meta.Renames = mergeRenames(nil, lines)
			}
			if changed {
				if err := m.writeRowMetaTx(ctx, tx, row); err != nil {
					return err
				}
			}
			if !named {
				break
			}
		}
		if named {
			if err := m.namesBackTx(ctx, tx, map[string]string{memberID: line.From}); err != nil {
				return err
			}
		}
		out, err = m.deriveRowTx(ctx, tx, rowID)
		return err
	})
	if err != nil {
		return Row{}, err
	}
	sess.Release()
	m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeEdited, OldestTouched: rowID, RefID: rowID})
	m.namesCameBack(chatID)
	return out, nil
}

// carryRenamesTx moves the lines of rows about to go to a row that stays.
func (m *Manager) carryRenamesTx(ctx context.Context, tx storage.Tx, to Row, gone []Row) error {
	lines := to.Meta.Renames
	for _, row := range gone {
		lines = mergeRenames(lines, row.Meta.Renames)
	}
	if slices.Equal(lines, to.Meta.Renames) {
		return nil
	}
	to.Meta.Renames = lines
	return m.writeRowMetaTx(ctx, tx, to)
}

// undoRenamesTx gives the members the names they had before the rows that go,
// which are the end of the chat. It reports whether there were any.
func (m *Manager) undoRenamesTx(ctx context.Context, tx storage.Tx, gone []Row) (bool, error) {
	names := map[string]string{}
	for _, row := range gone {
		for _, line := range row.Meta.Renames {
			if _, ok := names[line.MemberID]; !ok {
				names[line.MemberID] = line.From
			}
		}
	}
	return len(names) > 0, m.namesBackTx(ctx, tx, names)
}

func (m *Manager) namesBackTx(ctx context.Context, tx storage.Tx, names map[string]string) error {
	if m.hooks.NamesBack == nil || len(names) == 0 {
		return nil
	}
	return m.hooks.NamesBack(ctx, tx, names)
}

func (m *Manager) namesCameBack(chatID string) {
	if m.hooks.NamesCameBack != nil {
		m.hooks.NamesCameBack(chatID)
	}
}

// renameRows are the lines after a message as a prompt holds them.
func renameRows(r Row) []scroll.Row {
	var out []scroll.Row
	for _, line := range r.Meta.Renames {
		out = append(out, scroll.Row{
			ID: r.ID + ":renamed:" + line.MemberID, Position: int(r.Position), Turn: r.TurnOrdinal,
			Role: "system", Text: line.Text(),
		})
	}
	return out
}
