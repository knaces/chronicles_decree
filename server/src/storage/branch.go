// Atomic chat branch cloning (destination chat DB).
//
// Everything a branch copies into the new chat DB lands in one transaction:
// settings, party roster, starred lorebook references, remapped turns, the
// chat lorebook copied from the source DB, and image rows. Media files are
// filesystem copies (not transactional), so the caller removes the
// destination chat assets when this fails.
package storage

import (
	"context"
	"fmt"
	"time"
)

// BranchClone is the source content a branch copy writes into a new chat.
// ImageRecord.Path is the source asset path and AnchorTurnID is the source
// turn id (remapped to the copied turn).
type BranchClone struct {
	Settings  map[string]string
	Party     []PartyMember
	Favorites []ChatFavoriteRecord
	Turns     []ChatTurn
	Images    []ImageRecord
}

// BranchCloneResult reports the rows written by CloneChatBranch.
type BranchCloneResult struct {
	Turns []ChatTurn
}

// CloneChatBranch writes a complete branch into dstChatID in one
// transaction. copyAsset is called for each image after its row is inserted
// and receives the new image id; returning ("", nil) drops that image row
// (a missing source asset must not fail the branch). Any error rolls the
// whole clone back; media files must be cleaned up by the caller.
func (m *Manager) CloneChatBranch(ctx context.Context, srcChatID, dstChatID int64,
	in BranchClone, copyAsset func(id int64, src ImageRecord) (string, error)) (BranchCloneResult, error) {
	dst, err := m.Chat(ctx, dstChatID)
	if err != nil {
		return BranchCloneResult{}, err
	}
	lorebook, err := m.ListChatLorebook(ctx, srcChatID)
	if err != nil {
		return BranchCloneResult{}, err
	}
	tx, err := beginWrite(ctx, dst)
	if err != nil {
		return BranchCloneResult{}, fmt.Errorf("storage: clone branch begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op

	for key, value := range in.Settings {
		if err := upsertSetting(ctx, tx, key, value); err != nil {
			return BranchCloneResult{}, err
		}
	}
	for _, p := range in.Party {
		if err := putPartyMember(ctx, tx, p); err != nil {
			return BranchCloneResult{}, err
		}
	}
	insert, err := tx.PrepareContext(ctx,
		`INSERT INTO chatlog (ts, role, member, text, summary, compressed, compressed_text, position, origin, meta)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
	if err != nil {
		return BranchCloneResult{}, fmt.Errorf("storage: clone branch turns prepare: %w", err)
	}
	defer func() { _ = insert.Close() }()
	ids := make([]int64, 0, len(in.Turns))
	idMap := make(map[int64]int64, len(in.Turns))
	for _, turn := range in.Turns {
		res, err := insert.ExecContext(ctx, insertTurnArgs(turn)...)
		if err != nil {
			return BranchCloneResult{}, fmt.Errorf("storage: clone branch insert turn: %w", err)
		}
		id, err := res.LastInsertId()
		if err != nil {
			return BranchCloneResult{}, fmt.Errorf("storage: clone branch turn id: %w", err)
		}
		ids = append(ids, id)
		if turn.ID > 0 {
			idMap[turn.ID] = id
		}
	}
	update, err := tx.PrepareContext(ctx, `UPDATE chatlog SET meta = ?, parent_id = ?, parent_ids = ? WHERE id = ?`)
	if err != nil {
		return BranchCloneResult{}, fmt.Errorf("storage: clone branch meta prepare: %w", err)
	}
	defer func() { _ = update.Close() }()
	for i, turn := range in.Turns {
		meta := RemapTurnMeta(turn.Meta, idMap)
		parentID, parentIDsJSON := remapParentColumns(turn, idMap)
		if _, err := update.ExecContext(ctx, EncodeTurnMeta(meta), parentArg(parentID), parentIDsJSON, ids[i]); err != nil {
			return BranchCloneResult{}, fmt.Errorf("storage: clone branch remap turn meta: %w", err)
		}
	}

	for _, row := range lorebook {
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO lorebook (name, config, enabled) VALUES (?, ?, ?)`,
			row.Name, row.Config, boolInt(row.Enabled),
		); err != nil {
			return BranchCloneResult{}, fmt.Errorf("storage: clone branch lorebook %q: %w", row.Name, err)
		}
	}
	for _, fav := range in.Favorites {
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO chat_favorite (scope, book, name, position, created_at)
			 VALUES (?, ?, ?, ?, ?)`,
			fav.Scope, fav.Book, fav.Name, fav.Position, fav.CreatedAt,
		); err != nil {
			return BranchCloneResult{}, fmt.Errorf("storage: clone branch favorite %q: %w", fav.Name, err)
		}
	}

	destBySource := make(map[int64]int64, len(in.Images))
	for _, image := range in.Images {
		var anchor *int64
		if image.AnchorTurnID != nil {
			mapped, ok := idMap[*image.AnchorTurnID]
			if !ok {
				continue
			}
			anchor = &mapped
		}
		rec := image
		rec.ID = 0
		rec.AnchorTurnID = anchor
		rec.Path = ""
		// variant_of is a source-chat id; remap it after every row exists.
		rec.VariantOf = 0
		id, err := insertBranchImage(ctx, tx, rec)
		if err != nil {
			return BranchCloneResult{}, err
		}
		if copyAsset != nil {
			rel, err := copyAsset(id, image)
			if err != nil {
				return BranchCloneResult{}, err
			}
			if rel == "" {
				// The source asset is gone; keep the branch without this image.
				if _, err := tx.ExecContext(ctx, `DELETE FROM image WHERE id = ?`, id); err != nil {
					return BranchCloneResult{}, fmt.Errorf("storage: clone branch drop image %d: %w", id, err)
				}
				continue
			}
			if _, err := tx.ExecContext(ctx, `UPDATE image SET path = ? WHERE id = ?`, rel, id); err != nil {
				return BranchCloneResult{}, fmt.Errorf("storage: clone branch image path %d: %w", id, err)
			}
		}
		destBySource[image.ID] = id
	}
	for _, image := range in.Images {
		if image.VariantOf <= 0 {
			continue
		}
		dst, ok := destBySource[image.ID]
		if !ok {
			continue
		}
		root := destBySource[image.VariantOf]
		if _, err := tx.ExecContext(ctx, `UPDATE image SET variant_of = ? WHERE id = ?`, root, dst); err != nil {
			return BranchCloneResult{}, fmt.Errorf("storage: clone branch image variant %d: %w", dst, err)
		}
	}

	if err := tx.Commit(); err != nil {
		return BranchCloneResult{}, fmt.Errorf("storage: clone branch commit: %w", err)
	}
	out := make([]ChatTurn, 0, len(ids))
	for _, id := range ids {
		turn, err := m.ChatTurnByID(ctx, dstChatID, id)
		if err != nil {
			return BranchCloneResult{}, err
		}
		out = append(out, turn)
	}
	return BranchCloneResult{Turns: out}, nil
}

// insertBranchImage inserts one image row inside a transaction and returns
// its id. Path is filled by the caller after the asset copy.
func insertBranchImage(ctx context.Context, tx writeTx, r ImageRecord) (int64, error) {
	now := time.Now().Unix()
	if r.CreatedAt == 0 {
		r.CreatedAt = now
	}
	res, err := tx.ExecContext(ctx,
		`INSERT INTO image (ts, position, anchor_turn_id, member, status, origin,
		 prompt, negative, focus, focus_text, path, mime, width, height, seed,
		 steps, cfg, variant_of, prompt_override, provider, model, error, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		r.TS, r.Position, nullableInt(r.AnchorTurnID), r.Member, r.Status, r.Origin,
		r.Prompt, r.Negative, r.Focus, r.FocusText, r.Path, r.MIME, r.Width, r.Height, r.Seed,
		r.Steps, r.CFG, r.VariantOf, r.PromptOverride, r.Provider, r.Model, r.Error, r.CreatedAt, r.UpdatedAt,
	)
	if err != nil {
		return 0, fmt.Errorf("storage: clone branch image: %w", err)
	}
	return res.LastInsertId()
}
