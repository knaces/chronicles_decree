package chat

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/promptscope"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

// A reply variant is one text of a committed row. Row.Variants holds every text
// in generation order when there is more than one and is empty otherwise;
// Row.VariantIndex names the selected one, whose text always equals Row.Text.
// Prompts, search, and compression read Row.Text only.

func encodeVariants(variants []string) (string, error) {
	if len(variants) == 0 {
		return "[]", nil
	}
	raw, err := json.Marshal(variants)
	if err != nil {
		return "", apperr.Internal(err)
	}
	return string(raw), nil
}

func decodeVariants(raw string) ([]string, error) {
	out := []string{}
	if raw == "[]" {
		return out, nil
	}
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		return nil, apperr.Internal(fmt.Errorf("chat row variants: %w", err))
	}
	return out, nil
}

// appendVariant adds text to the prior texts and selects it. A text that is
// already present is selected in place.
func appendVariant(prior []string, text string) ([]string, int) {
	if len(prior) == 0 {
		return nil, 0
	}
	if i := slices.Index(prior, text); i >= 0 {
		return keepAlternatives(slices.Clone(prior), i)
	}
	return append(slices.Clone(prior), text), len(prior)
}

// keepAlternatives drops a variant list that has no alternative left.
func keepAlternatives(variants []string, selected int) ([]string, int) {
	if len(variants) < 2 {
		return nil, 0
	}
	return variants, selected
}

// variantKey names what a reply row stands for inside its turn, so a
// regenerated row takes over the variants of the row it replaces: the primary
// reply, one party member (individual or grouped), or a stage slot. Rows that
// are never replaced one for one have no key.
func variantKey(r Row) string {
	switch {
	case isPrimaryReplyRow(r):
		if r.Meta.Phase == "continue" {
			return ""
		}
		return promptscope.StageMain
	case r.Origin == "party" && r.MemberID != "":
		return promptscope.StageParty(r.MemberID)
	default:
		// Extra rows of one grouped reply commit through "<stage>#<n>" slots.
		stage, _, _ := strings.Cut(r.Stage, "#")
		return stage
	}
}

// priorVariants collects the texts of a turn's rows by variantKey. The first
// row of a key wins.
func priorVariants(turnRows []Row) map[string][]string {
	out := map[string][]string{}
	for _, r := range turnRows {
		key := variantKey(r)
		if key == "" || strings.TrimSpace(r.Text) == "" {
			continue
		}
		if _, ok := out[key]; ok {
			continue
		}
		if len(r.Variants) > 0 {
			out[key] = slices.Clone(r.Variants)
		} else {
			out[key] = []string{r.Text}
		}
	}
	return out
}

// SelectVariant is R1: it makes variant index the row's text, in the same write
// path as an edit. Selecting the current variant changes nothing.
func (m *Manager) SelectVariant(ctx context.Context, chatID, rowID string, expectedRevision int64, index int) (Row, error) {
	return m.changeVariants(ctx, chatID, rowID, expectedRevision, index, func(r Row) ([]string, int) {
		return r.Variants, index
	})
}

// RemoveVariant is R6 for one alternative: it removes variant index. Removing
// the selected variant selects its successor, or the new last one. The only
// text of a row is removed by deleting the row.
func (m *Manager) RemoveVariant(ctx context.Context, chatID, rowID string, expectedRevision int64, index int) (Row, error) {
	return m.changeVariants(ctx, chatID, rowID, expectedRevision, index, func(r Row) ([]string, int) {
		variants := slices.Delete(slices.Clone(r.Variants), index, index+1)
		selected := r.VariantIndex
		if selected > index || selected == len(variants) {
			selected--
		}
		return variants, selected
	})
}

// changeVariants applies one variant change with the row revision CAS and
// live-action guard of every row mutation. ChangeEdited publishes only when the
// row text changed.
func (m *Manager) changeVariants(ctx context.Context, chatID, rowID string, expectedRevision int64, index int, change func(Row) ([]string, int)) (Row, error) {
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
	textChanged := false
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		current, err := m.currentRowTx(ctx, tx, rowID, expectedRevision)
		if err != nil {
			return err
		}
		if index < 0 || index >= len(current.Variants) {
			return apperr.Validation("invalid variant", "index is out of range")
		}
		variants, selected := change(current)
		text := variants[selected]
		textChanged = text != current.Text
		variants, selected = keepAlternatives(variants, selected)
		switch {
		case textChanged:
			if err := m.writeRowTextTx(ctx, tx, current, text, variants, selected, now); err != nil {
				return err
			}
		case selected != current.VariantIndex || len(variants) != len(current.Variants):
			raw, err := encodeVariants(variants)
			if err != nil {
				return err
			}
			if _, err := tx.Exec(ctx,
				`UPDATE chat_row SET variants_json = ?, variant_index = ?, updated_at = ?, revision = revision + 1 WHERE id = ?`,
				raw, selected, now, current.ID); err != nil {
				return err
			}
		}
		out, err = m.deriveRowTx(ctx, tx, current.ID)
		return err
	})
	if err != nil {
		return Row{}, err
	}
	sess.Release()
	if textChanged {
		m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeEdited, OldestTouched: out.ID, RefID: out.ID})
	}
	return out, nil
}
