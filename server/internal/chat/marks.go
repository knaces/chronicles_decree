package chat

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"maps"
	"slices"
	"strings"
	"unicode/utf8"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

// TextMarks is what one text of a reply carries beside its words. Row.Marks
// maps textKey(text) to the marks of every variant; Row.Meta shows the ones of
// the selected text.
type TextMarks struct {
	// Expression is the name of the feeling it shows (internal/expression).
	Expression string `json:"expression,omitempty"`
	// Choices are the answers it offers the user.
	Choices []string `json:"choices,omitempty"`
	// CutOff is set when a length limit ended the text.
	CutOff bool `json:"cut_off,omitempty"`
	// Picture waits until the limit of automatic pictures has room
	// (internal/images/auto.go). It goes with the text it was asked for.
	Picture *HeldPicture `json:"picture,omitempty"`
	// Pictures are the ids of the automatic chat pictures made for it.
	Pictures []string `json:"pictures,omitempty"`
	// Background is what the chat shows behind its messages from here on.
	Background *Background `json:"background,omitempty"`
	// Music is the mood the story asked for with it.
	Music *Music `json:"music,omitempty"`
}

// Music is what the chat plays from here on: a mood, or the id or tags of a
// track; "none" is silence. At is when it was asked for, so that the last word
// counts, the story's or the user's.
type Music struct {
	Play string `json:"play"`
	At   int64  `json:"at"`
}

// Background is one picture behind the chat; an empty Picture clears it.
type Background struct {
	// Picture is a reference as stored values hold it (internal/pictures).
	Picture string `json:"picture,omitempty"`
	// Opacity in percent and Fit are what was asked for; empty leaves them to
	// the user's settings.
	Opacity int    `json:"opacity,omitempty"`
	Fit     string `json:"fit,omitempty"`
	// Before are the pictures the same reply showed before one that is being
	// made, the last first; they show until it is there. An empty one is none.
	Before []string `json:"before,omitempty"`
}

// HeldPicture is an automatic picture that was asked for and not made yet.
type HeldPicture struct {
	Mode   string `json:"mode"`
	Prompt string `json:"prompt,omitempty"`
	// EveryN is set when the chat's own rule asked, not the text.
	EveryN bool `json:"every_n,omitempty"`
	// Background is set for a picture to stand behind the chat; Tags name its
	// place.
	Background bool     `json:"background,omitempty"`
	Tags       []string `json:"tags,omitempty"`
}

// HeldPicture returns the picture the row's selected text waits for, or nil.
func (r Row) HeldPicture() *HeldPicture { return r.Marks[textKey(r.Text)].Picture }

func (t TextMarks) empty() bool {
	return t.Expression == "" && len(t.Choices) == 0 && !t.CutOff && t.Picture == nil && len(t.Pictures) == 0 && t.Background == nil && t.Music == nil
}

const (
	maxChoices     = 12
	maxChoiceRunes = 500
)

// NormalizeChoices trims the choices, joins each into one line, and drops empty,
// repeated, and overlong ones and everything past the first twelve. Choices are
// written by a model or an imported file, never trusted.
func NormalizeChoices(choices []string) []string {
	var out []string
	for _, choice := range choices {
		choice = strings.Join(strings.Fields(strings.ToValidUTF8(choice, "")), " ")
		if choice == "" || utf8.RuneCountInString(choice) > maxChoiceRunes || slices.Contains(out, choice) {
			continue
		}
		if out = append(out, choice); len(out) == maxChoices {
			break
		}
	}
	return out
}

func textKey(text string) string {
	sum := sha256.Sum256([]byte(text))
	return hex.EncodeToString(sum[:8])
}

// keepMarks returns the entries of prior that belong to a text of r.
func keepMarks(prior map[string]TextMarks, r Row) map[string]TextMarks {
	var out map[string]TextMarks
	for _, text := range append([]string{r.Text}, r.Variants...) {
		if marks := prior[textKey(text)]; !marks.empty() {
			if out == nil {
				out = map[string]TextMarks{}
			}
			out[textKey(text)] = marks
		}
	}
	return out
}

// markCutOff records that a length limit ended r's text.
func markCutOff(r *Row) {
	if r.Marks == nil {
		r.Marks = map[string]TextMarks{}
	}
	key := textKey(r.Text)
	marks := r.Marks[key]
	marks.CutOff = true
	r.Marks[key] = marks
}

// priorMarks collects the marks of a turn's rows by variantKey: two speakers can
// say the same words.
func priorMarks(turnRows []Row) map[string]map[string]TextMarks {
	out := map[string]map[string]TextMarks{}
	for _, r := range turnRows {
		if len(r.Marks) == 0 {
			continue
		}
		key := variantKey(r)
		if out[key] == nil {
			out[key] = map[string]TextMarks{}
		}
		maps.Copy(out[key], r.Marks)
	}
	return out
}

// SetRowExpression stores the expression of a row's selected text; "" clears it.
func (m *Manager) SetRowExpression(ctx context.Context, chatID, rowID, name string) error {
	return m.setRowMarks(ctx, chatID, rowID, func(marks *TextMarks) { marks.Expression = name })
}

// SetRowBackground stores the background that a row's selected text sets.
func (m *Manager) SetRowBackground(ctx context.Context, chatID, rowID string, background *Background) error {
	return m.setRowMarks(ctx, chatID, rowID, func(marks *TextMarks) { marks.Background = background })
}

// SetRowMusic stores the music that a row's selected text asks for.
func (m *Manager) SetRowMusic(ctx context.Context, chatID, rowID, play string) error {
	return m.setRowMarks(ctx, chatID, rowID, func(marks *TextMarks) { marks.Music = &Music{Play: play, At: m.nowMs()} })
}

// AwaitRowBackground sets a picture that is still to be made as the background.
func (m *Manager) AwaitRowBackground(ctx context.Context, chatID, rowID, picture string) error {
	return m.setRowMarks(ctx, chatID, rowID, func(marks *TextMarks) {
		was := marks.Background
		if was != nil && was.Picture == picture {
			return
		}
		next := &Background{Picture: picture}
		if was != nil {
			next.Before = append([]string{was.Picture}, was.Before...)
			next.Before = next.Before[:min(len(next.Before), 3)]
		}
		marks.Background = next
	})
}

// AddReplyPicture ties an automatic picture to the row's selected text, so it
// comes and goes with that version of the reply.
func (m *Manager) AddReplyPicture(ctx context.Context, chatID, rowID, imageID string) error {
	return m.setRowMarks(ctx, chatID, rowID, func(marks *TextMarks) {
		if !slices.Contains(marks.Pictures, imageID) {
			marks.Pictures = append(slices.Clone(marks.Pictures), imageID)
		}
	})
}

// ShowsPictureTx reports whether the row exists and its selected text is the
// one the automatic picture was made for.
func (m *Manager) ShowsPictureTx(ctx context.Context, tx storage.Tx, rowID, imageID string) (bool, error) {
	row, err := m.getRowTx(ctx, tx, rowID)
	if apperr.Is(err, apperr.CodeNotFound) {
		return false, nil
	}
	return slices.Contains(row.Meta.Pictures, imageID), err
}

// SetReplyChoices stores the answers a reply's selected text offers; none
// clears them. An empty rowID is the newest reply. It returns the row id and
// the choices kept.
func (m *Manager) SetReplyChoices(ctx context.Context, chatID, rowID string, choices []string) (string, []string, error) {
	rows, err := m.AllRows(ctx, chatID)
	if err != nil {
		return "", nil, err
	}
	for _, row := range slices.Backward(rows) {
		if row.Role == "assistant" && (rowID == "" || row.ID == rowID) {
			choices = NormalizeChoices(choices)
			return row.ID, choices, m.setRowMarks(ctx, chatID, row.ID, func(marks *TextMarks) { marks.Choices = choices })
		}
	}
	if rowID == "" {
		return "", nil, apperr.NotFound("there is no reply yet that this could belong to")
	}
	return "", nil, apperr.NotFound("reply not found")
}

// SetHeldPicture stores the picture a row's selected text waits for; nil clears
// it. Nobody sees it, so the row keeps its revision.
func (m *Manager) SetHeldPicture(ctx context.Context, chatID, rowID string, held *HeldPicture) error {
	return m.setRowMarks(ctx, chatID, rowID, func(marks *TextMarks) { marks.Picture = held })
}

// setRowMarks changes the marks of a row's selected text. It changes no text,
// so no search data or cached prompt changes.
func (m *Manager) setRowMarks(ctx context.Context, chatID, rowID string, change func(*TextMarks)) error {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return err
	}
	defer sess.Release()
	if err := m.checkLiveAction(ctx, chatID); err != nil {
		return err
	}
	changed := false
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		row, err := m.getRowTx(ctx, tx, rowID)
		if err != nil {
			return err
		}
		key := textKey(row.Text)
		before := row.Marks[key]
		after := before
		change(&after)
		changed = after.Expression != before.Expression || !slices.Equal(after.Choices, before.Choices) ||
			!slices.Equal(after.Pictures, before.Pictures) || after.Background != before.Background ||
			after.Music != before.Music
		if !changed && after.Picture == before.Picture {
			return nil
		}
		row.Marks = keepMarks(row.Marks, row)
		if row.Marks == nil {
			row.Marks = map[string]TextMarks{}
		}
		row.Marks[key] = after
		if after.empty() {
			delete(row.Marks, key)
		}
		raw, err := encodeRowMeta(row)
		if err != nil {
			return err
		}
		if !changed {
			_, err = tx.Exec(ctx, `UPDATE chat_row SET meta_json = ? WHERE id = ?`, raw, row.ID)
			return err
		}
		_, err = tx.Exec(ctx,
			`UPDATE chat_row SET meta_json = ?, updated_at = ?, revision = revision + 1 WHERE id = ?`, raw, m.nowMs(), row.ID)
		return err
	})
	if err != nil || !changed {
		return err
	}
	sess.Release()
	m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeRowMarks, RefID: rowID})
	return nil
}
