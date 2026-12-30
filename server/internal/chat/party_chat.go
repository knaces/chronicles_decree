package chat

import (
	"context"
	"encoding/json"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

// SettingChatType is what kind of chat this is. It is chosen at creation and
// never changes; absent is a story.
const SettingChatType = "chat_type"

const (
	TypeStory = "story"
	// TypeParty is a chat between equal members and the user: no universe
	// reply, and every message is a turn of its own.
	TypeParty = "party"
)

// IsPartyChat reports whether settings values belong to a party chat.
func IsPartyChat(values map[string]any) bool {
	return effectiveStringSetting(values, SettingChatType) == TypeParty
}

func parseChatType(raw json.RawMessage) (any, error) {
	value, err := ParseStringSetting(raw)
	if err != nil {
		return nil, err
	}
	if value != TypeStory && value != TypeParty {
		return nil, apperr.Validation("must be story or party", "chat_type")
	}
	return value, nil
}

// IsPartyChatTx is IsPartyChat for the settings of the chat whose database tx reads.
func IsPartyChatTx(ctx context.Context, tx storage.Tx) (bool, error) {
	row, err := readSettingsRowTx(ctx, tx)
	if err != nil {
		return false, err
	}
	values, err := decodeSettingsMap(row.dataJSON)
	return IsPartyChat(values), err
}

// PostMessage writes the user's message in a party chat. Nothing is reserved
// after it: who answers is asked for one member at a time.
func (m *Manager) PostMessage(ctx context.Context, chatID, text string) (Row, error) {
	if strings.TrimSpace(text) == "" {
		return Row{}, apperr.Validation("send text is required", "text")
	}
	if err := m.finishSettlement(ctx, chatID); err != nil {
		return Row{}, err
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return Row{}, err
	}
	defer sess.Release()
	if err := m.checkLiveAction(ctx, chatID); err != nil {
		return Row{}, err
	}
	now := m.nowMs()
	var out Row
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		pos, err := m.alloc.Next(ctx, tx, m.reservedPositions(chatID))
		if err != nil {
			return err
		}
		row := Row{ID: library.NewID(), Position: pos, Role: "user", Text: text, CreatedAt: now, UpdatedAt: now, Revision: 1}
		if err := m.insertRowTx(ctx, tx, row); err != nil {
			return err
		}
		out, err = m.deriveRowTx(ctx, tx, row.ID)
		return err
	})
	if err != nil {
		return Row{}, err
	}
	sess.Release()
	m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeAppended, RefID: out.ID})
	return out, nil
}

// newestTurn is what the next member of a party chat answers: the newest
// message a prompt can hold.
func newestTurn(rows []Row) []Row {
	for i := len(rows) - 1; i >= 0; i-- {
		if !rows[i].Meta.Hidden {
			return rows[i : i+1]
		}
	}
	return nil
}
