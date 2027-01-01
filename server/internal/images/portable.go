package images

import (
	"context"
	"fmt"
	"slices"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/storage"
)

// portableFolder holds the pictures of a chat in its archive.
const portableFolder = "media/"

func portablePath(img Image) (string, bool) {
	ext, ok := media.MIMEExt(img.MIME)
	return portableFolder + img.ID + "." + ext, ok
}

// Export returns the finished pictures of a chat and their files. A picture
// whose file is gone is left out.
func (m *Manager) Export(ctx context.Context, chatID string) ([]Image, []bundle.File, error) {
	if err := requireChat(m); err != nil {
		return nil, nil, err
	}
	if err := requireStore(m); err != nil {
		return nil, nil, err
	}
	var all []Image
	err := m.deps.Chat.ReadTx(ctx, chatID, func(tx storage.Tx) (err error) {
		all, err = queryImagesTx(ctx, tx, ` WHERE status = 'ready' ORDER BY position ASC, id ASC`)
		return err
	})
	if err != nil {
		return nil, nil, err
	}
	pictures, files := []Image{}, []bundle.File{}
	for _, img := range all {
		path, ok := portablePath(img)
		if !ok {
			continue
		}
		data, err := m.deps.Store.Read(ctx, img.StoragePath)
		if apperr.Is(err, apperr.CodeNotFound) {
			continue
		}
		if err != nil {
			return nil, nil, err
		}
		pictures = append(pictures, img)
		files = append(files, bundle.File{Path: path, Data: data})
	}
	return pictures, files, nil
}

// ImportTx writes exported pictures into a new chat. They keep their ids, which
// belong to the chat, so what its messages say about them holds. The caller
// removes the files with DeleteChat when the import fails. Kept pictures come
// from the chat that the import overwrites: one that finds its turn or place no
// more goes to the gallery.
func (m *Manager) ImportTx(ctx context.Context, tx storage.Tx, into chat.Imported, pictures []Image, files []bundle.File, kept bool) error {
	if err := requireStore(m); err != nil {
		return err
	}
	known, short := map[string]bool{}, map[string]bool{}
	for _, img := range pictures {
		known[img.ID] = true
	}
	for _, img := range pictures {
		path, ok := portablePath(img)
		at := slices.IndexFunc(files, func(f bundle.File) bool { return f.Path == path })
		if !ok || at < 0 {
			return apperr.Validation("a chat picture has no file", img.ID)
		}
		mime, ext, err := validateGeneratedImageData(files[at].Data)
		if err != nil {
			return err
		}
		if img.ShortID, err = media.ParseShortID(img.ShortID); err != nil {
			return err
		}
		if short[img.ShortID] {
			return apperr.Validation("two chat pictures have the same short id", img.ShortID)
		}
		short[img.ShortID] = true
		if img.AnchorTurnID != nil {
			row, ok := into.Rows[*img.AnchorTurnID]
			if img.AnchorTurnID = nil; ok {
				img.AnchorTurnID = &row
			}
			img.Removed = img.Removed || kept && !ok
		}
		if !img.Removed {
			err := m.deps.Chat.EnsureHistoryPositionFreeTx(ctx, tx, img.Position, "")
			if img.Removed = kept && apperr.Is(err, apperr.CodeConflict); err != nil && !img.Removed {
				return err
			}
		}
		img.ReplyRowID = into.Rows[img.ReplyRowID]
		if img.Removed {
			img.AnchorTurnID, img.ReplyRowID = nil, ""
		}
		if !known[img.VariantOf] {
			img.VariantOf = ""
		}
		img.Status, img.Error, img.MIME, img.Revision = StatusReady, "", mime, 1
		img.FileWidth, img.FileHeight = media.ImageSize(files[at].Data)
		if img.StoragePath, err = media.ChatImageRelPath(into.ChatID, img.ID, ext); err != nil {
			return err
		}
		if err := insertImageTx(ctx, tx, &img); err != nil {
			return fmt.Errorf("chat picture %s: %w", img.ShortID, err)
		}
		write := m.deps.Store.Write
		if kept {
			write = m.deps.Store.WriteAdmitted
		}
		if err := write(ctx, img.StoragePath, files[at].Data); err != nil {
			return err
		}
	}
	return nil
}
