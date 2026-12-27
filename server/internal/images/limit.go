package images

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strings"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/storage"
)

// AutoLimit bounds the pictures nobody asked for by hand: at most Max in Every
// turns, and none in the Rest turns that follow one (0 = no such bound).
type AutoLimit struct {
	Max   int
	Every int
	Rest  int
	// PerSpeaker counts the universe and each party member on its own.
	PerSpeaker bool
}

// allows reports whether a picture fits now, given the turns the earlier ones
// were made in.
func (l AutoLimit) allows(made []int, now int) bool {
	inWindow := 0
	for _, turn := range made {
		if since := now - turn; since > 0 && since <= l.Rest {
			return false
		} else if since < max(l.Every, 1) {
			inWindow++
		}
	}
	return l.Max <= 0 || inWindow < l.Max
}

// lane is what counts together: the whole chat, or one speaker.
func (l AutoLimit) lane(row chat.Row) string {
	if l.PerSpeaker {
		return row.MemberID
	}
	return ""
}

// autoState is what the limit is decided on. It is read from the chat each
// time, so swipes, deletions and branches need no bookkeeping.
type autoState struct {
	settings ImageSettings
	rows     []chat.Row
	index    map[string]int // row id -> its place in rows
	turns    []int          // the turn of each row
	made     map[string][]int
	latest   map[string]int // lane -> the newest row that has its picture
}

func (s *autoState) now() int { return s.turns[len(s.turns)-1] }

func (s *autoState) add(rowID string, turn int) {
	i, ok := s.index[rowID]
	if !ok {
		return
	}
	lane := s.settings.AutoLimit.lane(s.rows[i])
	s.made[lane] = append(s.made[lane], max(turn, s.turns[i]))
	if last, ok := s.latest[lane]; !ok || i > last {
		s.latest[lane] = i
	}
}

// autoTurns numbers the turns the limit counts: main replies, or every reply in
// a free-form party. All rows up to the next one belong to the turn.
func autoTurns(rows []chat.Row, party bool) []int {
	turns, n := make([]int, len(rows)), 0
	for i, row := range rows {
		if startsAutoTurn(row, party) {
			n++
		}
		turns[i] = n
	}
	return turns
}

func startsAutoTurn(row chat.Row, party bool) bool {
	if party {
		return row.Role == "assistant" && row.Meta.Phase != "greeting"
	}
	return chat.IsPrimaryReplyRow(row)
}

func (m *Manager) autoState(ctx context.Context, chatID string) (*autoState, error) {
	if err := requireChat(m); err != nil {
		return nil, err
	}
	settings, err := m.effectiveSettings(ctx, chatID)
	if err != nil {
		return nil, err
	}
	chatSettings, err := m.deps.Chat.GetSettings(ctx, chatID)
	if err != nil {
		return nil, err
	}
	rows, err := m.deps.Chat.AllRows(ctx, chatID)
	if err != nil {
		return nil, err
	}
	party := chat.IsPartyChat(chatSettings.Values)
	s := &autoState{settings: settings, rows: rows, index: map[string]int{}, turns: autoTurns(rows, party), made: map[string][]int{}, latest: map[string]int{}}
	shown := map[string]string{} // the pictures of the versions that are shown -> their reply
	for i, row := range rows {
		s.index[row.ID] = i
		for _, id := range row.Meta.Pictures {
			shown[id] = row.ID
		}
	}
	err = m.deps.Chat.ReadTx(ctx, chatID, func(tx storage.Tx) error {
		found, err := tx.Query(ctx, `SELECT id, created_at FROM chat_image
			WHERE reply_row_id <> '' AND variant_of = '' AND status IN ('queued', 'generating', 'ready')`)
		if err != nil {
			return err
		}
		defer found.Close()
		for found.Next() {
			var id string
			var at int64
			if err := found.Scan(&id, &at); err != nil {
				return err
			}
			// A picture that waited counts from the turn it was made in.
			turn := 0
			for i, row := range rows {
				if row.CreatedAt <= at && startsAutoTurn(row, party) {
					turn = s.turns[i]
				}
			}
			s.add(shown[id], turn)
		}
		return found.Err()
	})
	if err != nil || m.deps.QueuedImages == nil {
		return s, err
	}
	queued, err := m.deps.QueuedImages(ctx, chatID)
	for _, p := range queued {
		s.add(shown[p.ID], s.turns[max(len(s.turns)-1, 0)])
	}
	return s, err
}

// payload is the image action for one picture of a reply. The reply's version
// refers to the picture from then on.
func (m *Manager) payload(ctx context.Context, chatID string, s *autoState, i int, ask chat.HeldPicture) (json.RawMessage, error) {
	row, turnID := s.rows[i], turnOf(s.rows[:i+1])
	if turnID == "" {
		return nil, nil
	}
	// The same request for the same text has the same id, so it is made once.
	sum := sha256.Sum256([]byte(strings.Join(append([]string{row.ID, row.Text, ask.Mode, ask.Prompt}, ask.Tags...), "\x00")))
	id := hex.EncodeToString(sum[:16])
	if err := m.deps.Chat.AddReplyPicture(ctx, chatID, row.ID, id); err != nil {
		return nil, err
	}
	out := map[string]any{"mode": ask.Mode, "anchor_turn_id": turnID, "reply_row_id": row.ID, "id": id}
	if ask.Prompt != "" {
		out["prompt"] = ask.Prompt
	}
	if ask.Background {
		out["background"], out["tags"] = true, ask.Tags
		// The chat keeps its background until this picture is there.
		if err := m.deps.Chat.SetRowBackground(ctx, chatID, row.ID, &chat.Background{Picture: id}); err != nil {
			return nil, err
		}
	}
	return json.Marshal(out)
}

// AutoKey names the request for one picture, so asking twice for the same one
// queues it once.
func AutoKey(payload json.RawMessage) string {
	sum := sha256.Sum256(payload)
	return "auto-image-" + hex.EncodeToString(sum[:16])
}

// AskPicture decides on a picture a reply asked for. It returns the payload to
// queue, or nil when the limit has no room: then the picture waits with the
// reply, in place of an earlier one that waited there.
func (m *Manager) AskPicture(ctx context.Context, chatID, replyRowID, mode, prompt string) (json.RawMessage, error) {
	s, err := m.autoState(ctx, chatID)
	if err != nil {
		return nil, err
	}
	return m.askPicture(ctx, chatID, s, replyRowID, chat.HeldPicture{Mode: mode, Prompt: strings.TrimSpace(prompt)})
}

func (m *Manager) askPicture(ctx context.Context, chatID string, s *autoState, replyRowID string, ask chat.HeldPicture) (json.RawMessage, error) {
	i, ok := s.index[replyRowID]
	if !ok {
		return nil, nil
	}
	limit := s.settings.AutoLimit
	if !limit.allows(s.made[limit.lane(s.rows[i])], s.now()) {
		return nil, m.deps.Chat.SetHeldPicture(ctx, chatID, replyRowID, &ask)
	}
	return m.payload(ctx, chatID, s, i, ask)
}

// releaseHeld returns the waiting pictures there is room for now and their replies. Only the
// newest request of a lane counts, and none once a later reply has a picture:
// pictures show where the story is, never where it was before the last one.
func (m *Manager) releaseHeld(ctx context.Context, chatID string, s *autoState) (out []json.RawMessage, rowIDs []string, err error) {
	limit := s.settings.AutoLimit
	seen := map[string]bool{}
	for i := len(s.rows) - 1; i >= 0; i-- {
		row := s.rows[i]
		held, lane := row.HeldPicture(), limit.lane(row)
		if held == nil {
			continue
		}
		if last, ok := s.latest[lane]; seen[lane] || ok && last >= i {
			if err := m.deps.Chat.SetHeldPicture(ctx, chatID, row.ID, nil); err != nil {
				return out, rowIDs, err
			}
			continue
		}
		seen[lane] = true
		if held.EveryN && s.settings.AutoEvery <= 0 || held.Background && !s.settings.SceneBackgrounds || !limit.allows(s.made[lane], s.now()) {
			continue
		}
		payload, err := m.payload(ctx, chatID, s, i, *held)
		if err != nil {
			return out, rowIDs, err
		}
		if err := m.deps.Chat.SetHeldPicture(ctx, chatID, row.ID, nil); err != nil {
			return out, rowIDs, err
		}
		if payload != nil {
			out, rowIDs = append(out, payload), append(rowIDs, row.ID)
		}
	}
	return out, rowIDs, nil
}
