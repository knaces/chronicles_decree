package chat

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/storage"
)

// ImportOptions are the parts of an import that differ between a file for one
// chat and a file of the whole profile.
type ImportOptions struct {
	// Name is used instead of the name in the file.
	Name string
	// KeepDates keeps when the chat was made and last used.
	KeepDates bool
	// KeepConnection accepts a connection the chat names; nil accepts none.
	KeepConnection func(id string) bool
	// Pictures are the ids of the chat pictures that Extra writes.
	Pictures map[string]bool
	// Extra writes the other chat-database owners in the same transaction.
	Extra func(tx storage.Tx, into Imported) error
}

// Imported is where an import writes: the new chat, and its new row ids by the
// ones in the file.
type Imported struct {
	ChatID string
	Rows   map[string]string
}

// Import adds an exported transcript as a new chat. Every row, lorebook, entry,
// and note gets a new id, so a file never collides with a chat already here.
// References this profile does not have are dropped and returned as unresolved.
// Creation hooks and greetings do not run; a failure removes the new chat's
// files.
func (m *Manager) Import(ctx context.Context, in Transcript, opts ImportOptions) (Chat, []string, error) {
	name := strings.TrimSpace(cmp.Or(opts.Name, in.Chat.Name))
	if name == "" {
		return Chat{}, nil, apperr.Validation("chat name is required", "name")
	}
	settings, unresolved, err := m.importSettings(ctx, in.Settings, opts.KeepConnection)
	if err != nil {
		return Chat{}, nil, err
	}
	now := m.nowMs()
	chat := Chat{ID: newOpaqueChatID(), Name: name, CreatedAt: now, UpdatedAt: now, Revision: 1}
	if opts.KeepDates && in.Chat.CreatedAt > 0 {
		// The registry starts a chat as last used when it was updated.
		chat.CreatedAt = in.Chat.CreatedAt
		chat.UpdatedAt = max(in.Chat.ActiveAt, chat.CreatedAt)
	}
	into := Imported{ChatID: chat.ID, Rows: make(map[string]string, len(in.Rows))}
	sess, err := m.store.Acquire(ctx, chat.ID)
	if err != nil {
		return Chat{}, nil, err
	}
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		missing, books, err := m.importLoreTx(ctx, tx, in, now)
		if err != nil {
			return err
		}
		if toggles, ok := settingBoolMap(settings[SettingTogglesLorebook]); ok {
			renamed := make(map[string]bool, len(toggles))
			for key, on := range toggles {
				if id, ok := books[key]; ok {
					renamed[id] = on
				} else if key == LorebookToggleUniverse {
					renamed[key] = on
				}
			}
			settings[SettingTogglesLorebook] = renamed
		}
		if err := insertSettingsRowTx(ctx, tx, settings, now); err != nil {
			return err
		}
		unresolved = append(unresolved, missing...)
		for i, r := range in.Rows {
			id, err := m.importRowTx(ctx, tx, r, opts.Pictures)
			if err != nil {
				return fmt.Errorf("chat row %d: %w", i+1, err)
			}
			into.Rows[r.ID] = id
		}
		if opts.Extra != nil {
			return opts.Extra(tx, into)
		}
		return nil
	})
	sess.Release()
	if err == nil {
		err = m.insertChat(ctx, chat)
	}
	if err != nil {
		if cleanupErr := m.store.Delete(context.WithoutCancel(ctx), chat.ID); cleanupErr != nil {
			err = errors.Join(err, fmt.Errorf("chat: cleanup failed import %q: %w", chat.ID, cleanupErr))
		}
		return Chat{}, nil, err
	}
	return chat, unresolved, nil
}

// importSettings keeps the settings that hold here, and of the connections the
// ones keepConnection accepts. A permission is never carried: whoever made the
// file does not decide what loads here. What the file lacks comes from the
// defaults, as in a new chat.
func (m *Manager) importSettings(ctx context.Context, in map[string]any, keepConnection func(id string) bool) (map[string]any, []string, error) {
	values := make(map[string]any, len(in))
	unresolved := []string{}
	connections := m.ConnectionRefKeys()
	for _, key := range slices.Sorted(maps.Keys(in)) {
		if key == SettingInternetPictures || in[key] == nil {
			continue
		}
		if slices.Contains(connections, key) {
			if id, _ := in[key].(string); keepConnection == nil || !keepConnection(id) {
				continue
			}
		}
		if _, ok := m.settingParser(key); !ok {
			unresolved = append(unresolved, fmt.Sprintf("setting %q", key))
			continue
		}
		value, err := m.normalizeSettingValue(key, in[key])
		if err != nil {
			return nil, nil, err
		}
		values[key] = value
	}
	if id := effectiveStringSetting(values, SettingUniverseID); id != "" {
		info, ok, err := m.resolveUniverse(ctx, id)
		if err != nil {
			return nil, nil, err
		}
		scenario := effectiveStringSetting(values, SettingScenario)
		if !ok {
			unresolved = append(unresolved, fmt.Sprintf("universe card %q", id))
			values[SettingUniverseID], values[SettingScenario] = "", ""
		} else if scenario != "" && !slices.ContainsFunc(info.Scenarios, func(sc UniverseScenario) bool { return sc.Name == scenario }) {
			unresolved = append(unresolved, fmt.Sprintf("scenario %q", scenario))
			values[SettingScenario] = ""
		}
	}
	for _, ref := range []struct {
		key, label string
		exists     func(context.Context, string) (bool, error)
	}{
		{SettingPromptbookRefs, "promptbook entry", m.promptbookExists},
		{SettingLorebookRefs, "lorebook", m.lorebookExists},
	} {
		ids, ok := values[ref.key].([]string)
		if !ok {
			continue
		}
		kept := []string{}
		for _, id := range ids {
			found, err := ref.exists(ctx, id)
			if err != nil {
				return nil, nil, err
			}
			if found {
				kept = append(kept, id)
			} else {
				unresolved = append(unresolved, fmt.Sprintf("%s %q", ref.label, id))
			}
		}
		values[ref.key] = kept
	}
	defaults, err := m.settingDefaults(ctx)
	if err != nil {
		return nil, nil, err
	}
	for key, value := range defaults {
		if _, ok := values[key]; !ok {
			values[key] = value
		}
	}
	typed, err := m.typedSettingsFromValues(values)
	if err != nil {
		return nil, nil, err
	}
	if _, err := m.validateTypedSettings(ctx, typed); err != nil {
		return nil, nil, err
	}
	return values, unresolved, nil
}

// importLoreTx writes the chat lorebooks and the starred notes that point into
// them or into a lorebook this profile has. It also returns the new book ids by
// their old ids.
func (m *Manager) importLoreTx(ctx context.Context, tx storage.Tx, in Transcript, now int64) ([]string, map[string]string, error) {
	var unresolved []string
	type entryRef struct{ book, entry string }
	entries := map[entryRef]entryRef{}
	books := map[string]string{}
	for _, book := range in.Lorebooks {
		name := strings.TrimSpace(book.Name)
		if name == "" {
			return nil, nil, apperr.Validation("chat lorebook name is required", "name")
		}
		if _, err := m.getBookByNameTx(ctx, tx, name); err == nil {
			return nil, nil, apperr.Validation("duplicate chat lorebook name", name)
		} else if !apperr.Is(err, apperr.CodeNotFound) {
			return nil, nil, err
		}
		created, err := m.insertBookTx(ctx, tx, name, now)
		if err != nil {
			return nil, nil, err
		}
		books[book.ID] = created.ID
		for _, e := range book.Entries {
			key := strings.TrimSpace(e.Key)
			if key == "" {
				return nil, nil, apperr.Validation("chat lorebook entry key is required", "key")
			}
			spec, err := m.normalizeLoreSpec(key, e.Spec)
			if err != nil {
				return nil, nil, err
			}
			entry := ChatLorebookEntry{ID: library.NewID(), BookID: created.ID, Key: key, Position: e.Position,
				Spec: spec, CreatedAt: now, UpdatedAt: now, Revision: 1}
			if err := m.insertEntryTx(ctx, tx, entry); err != nil {
				return nil, nil, err
			}
			entries[entryRef{book.ID, e.ID}] = entryRef{created.ID, entry.ID}
		}
	}
	for _, n := range in.Starred {
		ref, found := entryRef{n.LorebookID, n.EntryID}, false
		switch n.BookScope {
		case "chat":
			ref, found = entries[ref]
		case "profile":
			var err error
			if _, _, found, err = m.resolveProfileLoreEntry(ctx, ref.book, ref.entry); err != nil {
				return nil, nil, err
			}
		default:
			return nil, nil, apperr.Validation("invalid starred note", "book_scope must be chat or profile")
		}
		if !found {
			unresolved = append(unresolved, fmt.Sprintf("starred note %q", n.Title))
			continue
		}
		if err := m.insertNoteTx(ctx, tx, StarredNote{ID: library.NewID(), EntryID: ref.entry, LorebookID: ref.book,
			BookScope: n.BookScope, Position: max(n.Position, 0), Enabled: n.Enabled, Comment: n.Comment,
			CreatedAt: now, UpdatedAt: now, Revision: 1}); err != nil {
			return nil, nil, err
		}
	}
	return unresolved, books, nil
}

func (m *Manager) importRowTx(ctx context.Context, tx storage.Tx, in TranscriptRow, pictures map[string]bool) (string, error) {
	r := in.Row
	if r.Position < 0 || r.Position > maxPosition {
		return "", apperr.Validation("invalid chat row", "position is out of range")
	}
	if len(r.Variants) == 0 {
		r.VariantIndex = 0
	} else if r.VariantIndex < 0 || r.VariantIndex >= len(r.Variants) || r.Variants[r.VariantIndex] != r.Text {
		return "", apperr.Validation("invalid chat row", "variant_index must name the variant holding the row's text")
	}
	r.ID = library.NewID()
	r.Meta.JobID = "" // names a job of the source chat
	r.Revision = 1
	r.Stage, r.Summary = in.Stage, in.Summary
	for key, marks := range in.Marks {
		marks.Choices = NormalizeChoices(marks.Choices)
		marks.Picture = nil // a file does not order pictures
		marks.Pictures = slices.DeleteFunc(marks.Pictures, func(id string) bool { return !pictures[id] })
		if b := marks.Background; b != nil && (b.Opacity < 0 || b.Opacity > 100) {
			b.Opacity = 0
		}
		in.Marks[key] = marks
	}
	r.Marks = keepMarks(in.Marks, r)
	r.CompressedText, r.CompressedAt, r.CompressedModel = in.CompressedText, in.CompressedAt, in.CompressedModel
	return r.ID, m.insertRowTx(ctx, tx, r)
}
