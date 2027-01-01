package httpapi

import (
	"fmt"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/catalog"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/promptbook"
	"chronicles-decree/server/internal/quickreply"
	"chronicles-decree/server/internal/sharing"
	"chronicles-decree/server/internal/universe"
)

// RegisterLibraryRoutes registers the content-library routes.
func RegisterLibraryRoutes(reg *Registry, deps Deps) {
	h := &handlers{deps: deps}

	// Templates.
	Register[NoRequest, TemplatesResponse](reg, http.MethodGet, "/library/templates",
		"List shipped template catalog with imported state", AccessSession, h.listTemplates)
	Register[TemplatesImportRequest, TemplatesImportResponse](reg, http.MethodPost, "/library/templates/import",
		"Import selected templates using the shared decision contract", AccessSession, h.importTemplates)
	RegisterStream[NoRequest, []byte](reg, http.MethodGet, "/library/templates/{kind}/{name}/picture",
		"Stream the first picture of a shipped template (kind universe or character)", AccessSession, h.templatePicture)

	// Universes.
	Register[NoRequest, UniversesResponse](reg, http.MethodGet, "/universes",
		"List universe cards", AccessSession, h.listUniverses)
	Register[universe.CardInput, UniverseResponse](reg, http.MethodPost, "/universes",
		"Create a universe card", AccessSession, h.createUniverse)
	Register[NoRequest, UniverseResponse](reg, http.MethodGet, "/universes/{id}",
		"Get a universe card by id", AccessSession, h.getUniverse)
	Register[UniverseUpdateRequest, UniverseResponse](reg, http.MethodPut, "/universes/{id}",
		"Update a universe card with revision CAS", AccessSession, h.updateUniverse)
	Register[LibraryDeleteRequest, Empty](reg, http.MethodDelete, "/universes/{id}",
		"Delete a universe card with revision CAS", AccessSession, h.deleteUniverse)

	Register[UniverseCharactersAddRequest, BundleImportResponse](reg, http.MethodPost, "/universes/{id}/characters/add",
		"Copy characters bundled with a universe into the library, reusing identical ones", AccessSession, h.addUniverseCharacters)

	// Characters.
	Register[NoRequest, CharactersResponse](reg, http.MethodGet, "/characters",
		"List character sheets", AccessSession, h.listCharacters)
	Register[character.SheetInput, CharacterResponse](reg, http.MethodPost, "/characters",
		"Create a character sheet", AccessSession, h.createCharacter)
	Register[NoRequest, CharacterResponse](reg, http.MethodGet, "/characters/{id}",
		"Get a character sheet by id", AccessSession, h.getCharacter)
	Register[CharacterUpdateRequest, CharacterResponse](reg, http.MethodPut, "/characters/{id}",
		"Update a character sheet with revision CAS", AccessSession, h.updateCharacter)
	Register[LibraryDeleteRequest, Empty](reg, http.MethodDelete, "/characters/{id}",
		"Delete a character sheet with revision CAS", AccessSession, h.deleteCharacter)

	// Lorebooks and entries.
	Register[NoRequest, LorebooksResponse](reg, http.MethodGet, "/lorebooks",
		"List user lorebooks", AccessSession, h.listLorebooks)
	Register[lorebook.BookInput, LorebookResponse](reg, http.MethodPost, "/lorebooks",
		"Create a user lorebook", AccessSession, h.createLorebook)
	Register[NoRequest, LorebookDetailResponse](reg, http.MethodGet, "/lorebooks/{id}",
		"Get a lorebook with its entries", AccessSession, h.getLorebook)
	Register[LorebookUpdateRequest, LorebookResponse](reg, http.MethodPut, "/lorebooks/{id}",
		"Update lorebook metadata with revision CAS", AccessSession, h.updateLorebook)
	Register[LibraryDeleteRequest, Empty](reg, http.MethodDelete, "/lorebooks/{id}",
		"Delete a lorebook and its entries with revision CAS", AccessSession, h.deleteLorebook)
	Register[NoRequest, LorebookEntriesResponse](reg, http.MethodGet, "/lorebooks/{id}/entries",
		"List a lorebook's entries", AccessSession, h.listLorebookEntries)
	Register[lorebook.EntryInput, LorebookEntryResponse](reg, http.MethodPost, "/lorebooks/{id}/entries",
		"Create a lorebook entry", AccessSession, h.createLorebookEntry)
	Register[LorebookEntryUpdateRequest, LorebookEntryResponse](reg, http.MethodPut, "/lorebooks/{id}/entries/{entryId}",
		"Update a lorebook entry with revision CAS", AccessSession, h.updateLorebookEntry)
	Register[LibraryDeleteRequest, LorebookEntryDeleteResponse](reg, http.MethodDelete, "/lorebooks/{id}/entries/{entryId}",
		"Delete a lorebook entry with revision CAS", AccessSession, h.deleteLorebookEntry)
	Register[LorebookEntriesReorderRequest, LorebookEntriesResponse](reg, http.MethodPost, "/lorebooks/{id}/entries/reorder",
		"Reorder a lorebook's entries (complete id permutation with book revision CAS)", AccessSession, h.reorderLorebookEntries)

	// Promptbook.
	Register[NoRequest, PromptbookEntriesResponse](reg, http.MethodGet, "/promptbook",
		"List promptbook entries", AccessSession, h.listPromptbook)
	Register[promptbook.Input, PromptbookEntryResponse](reg, http.MethodPost, "/promptbook",
		"Create a promptbook entry", AccessSession, h.createPromptbook)
	Register[NoRequest, PromptbookEntryResponse](reg, http.MethodGet, "/promptbook/{id}",
		"Get a promptbook entry by id", AccessSession, h.getPromptbook)
	Register[PromptbookUpdateRequest, PromptbookEntryResponse](reg, http.MethodPut, "/promptbook/{id}",
		"Update a promptbook entry with revision CAS", AccessSession, h.updatePromptbook)
	Register[LibraryDeleteRequest, Empty](reg, http.MethodDelete, "/promptbook/{id}",
		"Delete a promptbook entry with revision CAS", AccessSession, h.deletePromptbook)

	// Quick replies.
	Register[NoRequest, QuickRepliesResponse](reg, http.MethodGet, "/quick-replies",
		"List quick replies", AccessSession, h.listQuickReplies)
	Register[quickreply.Input, QuickReplyResponse](reg, http.MethodPost, "/quick-replies",
		"Create a quick reply", AccessSession, h.createQuickReply)
	Register[QuickReplyUpdateRequest, QuickReplyResponse](reg, http.MethodPut, "/quick-replies/{id}",
		"Update a quick reply with revision CAS", AccessSession, h.updateQuickReply)
	Register[LibraryDeleteRequest, Empty](reg, http.MethodDelete, "/quick-replies/{id}",
		"Delete a quick reply with revision CAS", AccessSession, h.deleteQuickReply)
	Register[QuickReplyReorderRequest, QuickRepliesResponse](reg, http.MethodPost, "/quick-replies/reorder",
		"Reorder quick replies (listed first, unlisted keep relative order)", AccessSession, h.reorderQuickReplies)

	// Favorites.
	for _, f := range []struct{ path, kind string }{
		{"/universes", bundle.KindUniverse}, {"/characters", bundle.KindCharacter},
		{"/lorebooks", bundle.KindLorebook}, {"/promptbook", bundle.KindPromptbook},
	} {
		Register[FavoriteRequest, FavoriteRequest](reg, http.MethodPut, f.path+"/{id}/favorite",
			"Mark or unmark a "+f.kind+" as a favorite", AccessSession,
			func(c *Call, req FavoriteRequest) (FavoriteRequest, error) {
				return req, c.Space.Catalog.SetFavorite(c.Context, f.kind, c.Params["id"], req.Favorite)
			})
	}

	// Where an entity came from.
	Register[NoRequest, EntitySourceResponse](reg, http.MethodGet, "/library/sources/{kind}/{id}",
		"Get where a library entity came from and how it compares with that", AccessSession, h.getEntitySource)
	Register[LibraryDeleteRequest, EntitySourceResponse](reg, http.MethodPost, "/library/sources/{kind}/{id}/reset",
		"Replace a library entity with what came in, or with its shipped template, with revision CAS", AccessSession, h.resetEntitySource)

	Register[LinkImportRequest, SillyTavernImportResponse](reg, http.MethodPost, "/library/links/import",
		"Download a card file from a public address and import it atomically", AccessSession, h.importLink)
	Register[Empty, EntitySourceResponse](reg, http.MethodPost, "/library/sources/{kind}/{id}/check",
		"Download the link of a library entity again and compare; changes nothing", AccessSession, h.checkEntityLink)
	Register[LibraryDeleteRequest, EntitySourceResponse](reg, http.MethodPost, "/library/sources/{kind}/{id}/update",
		"Replace a library entity with the file behind its link, with revision CAS", AccessSession, h.updateEntityFromLink)

	// Duplicates.
	Register[Empty, UniverseResponse](reg, http.MethodPost, "/universes/{id}/duplicate",
		"Duplicate a universe card and its gallery", AccessSession, h.duplicateUniverse)
	Register[Empty, CharacterResponse](reg, http.MethodPost, "/characters/{id}/duplicate",
		"Duplicate a character sheet and its gallery", AccessSession, h.duplicateCharacter)
	Register[Empty, LorebookResponse](reg, http.MethodPost, "/lorebooks/{id}/duplicate",
		"Duplicate a lorebook and its entries", AccessSession, h.duplicateLorebook)
	Register[Empty, PromptbookEntryResponse](reg, http.MethodPost, "/promptbook/{id}/duplicate",
		"Duplicate a promptbook entry", AccessSession, h.duplicatePromptbook)
	Register[Empty, QuickReplyResponse](reg, http.MethodPost, "/quick-replies/{id}/duplicate",
		"Duplicate a quick reply (without its shortcut)", AccessSession, h.duplicateQuickReply)

	// Bundles and archives.
	Register[NoRequest, bundle.JSONBundle](reg, http.MethodGet, "/bundles/export/{kind}/{id}",
		"Export one entity as a JSON bundle", AccessSession, h.exportBundle)
	RegisterStream[NoRequest, []byte](reg, http.MethodGet, "/bundles/archive/{kind}/{id}",
		"Export one universe, character, or chat as a zip archive (?music=1 adds its tracks, ?pictures=0 leaves its pictures out)", AccessSession, h.exportArchive)
	Register[BundleImportRequest, BundleImportResponse](reg, http.MethodPost, "/bundles/import",
		"Import a JSON bundle atomically", AccessSession, h.importBundle)
	RegisterStream[NoRequest, BundleImportResponse](reg, http.MethodPost, "/bundles/import-archive",
		"Import a zip archive atomically (?mode=&file=)", AccessSession, h.importArchive)

	// Chat lorebook export and copy to the user library.
	Register[NoRequest, bundle.JSONBundle](reg, http.MethodGet, "/chats/{id}/lorebook/export",
		"Export a chat lorebook as a lorebook JSON bundle", AccessSession, h.exportChatLorebook)
	Register[NoRequest, BundleImportResponse](reg, http.MethodPost, "/chats/{id}/lorebook/copy",
		"Copy a chat lorebook into the user library", AccessSession, h.copyChatLorebook)

	// Shared drop folders.
	Register[NoRequest, SharedFilesResponse](reg, http.MethodGet, "/shared-files",
		"List shared drop-folder files (?root=public|profile)", AccessSession, h.listSharedFiles)
	RegisterStream[NoRequest, []byte](reg, http.MethodGet, "/shared-files/{name}",
		"Read a shared drop-folder file (?root=public|profile)", AccessSession, h.readSharedFile)
	registerSharedWriteRoutes(reg, h)
}

func (h *handlers) duplicateUniverse(c *Call, _ Empty) (UniverseResponse, error) {
	id, err := c.Space.Catalog.Duplicate(c.Context, bundle.KindUniverse, c.Params["id"])
	if err != nil {
		return UniverseResponse{}, err
	}
	out, err := c.Space.Universes.Get(c.Context, id)
	if err != nil {
		return UniverseResponse{}, err
	}
	return UniverseResponse{Universe: withUniverseLorebookSize(c, out)}, nil
}

func (h *handlers) duplicateCharacter(c *Call, _ Empty) (CharacterResponse, error) {
	id, err := c.Space.Catalog.Duplicate(c.Context, bundle.KindCharacter, c.Params["id"])
	if err != nil {
		return CharacterResponse{}, err
	}
	out, err := c.Space.Characters.Get(c.Context, id)
	if err != nil {
		return CharacterResponse{}, err
	}
	return CharacterResponse{Character: out}, nil
}

func (h *handlers) duplicateLorebook(c *Call, _ Empty) (LorebookResponse, error) {
	id, err := c.Space.Catalog.Duplicate(c.Context, bundle.KindLorebook, c.Params["id"])
	if err != nil {
		return LorebookResponse{}, err
	}
	out, err := c.Space.Lorebooks.GetBook(c.Context, id)
	if err != nil {
		return LorebookResponse{}, err
	}
	out.Size = h.lorebookSize(c, out.ID)
	return LorebookResponse{Lorebook: out}, nil
}

func (h *handlers) duplicatePromptbook(c *Call, _ Empty) (PromptbookEntryResponse, error) {
	id, err := c.Space.Catalog.Duplicate(c.Context, bundle.KindPromptbook, c.Params["id"])
	if err != nil {
		return PromptbookEntryResponse{}, err
	}
	out, err := c.Space.Promptbook.Get(c.Context, id)
	if err != nil {
		return PromptbookEntryResponse{}, err
	}
	return PromptbookEntryResponse{Entry: out}, nil
}

func (h *handlers) duplicateQuickReply(c *Call, _ Empty) (QuickReplyResponse, error) {
	entry, err := c.Space.QuickReplies.Duplicate(c.Context, c.Params["id"])
	if err != nil {
		return QuickReplyResponse{}, err
	}
	return QuickReplyResponse{Entry: entry}, nil
}

func (h *handlers) getEntitySource(c *Call, _ NoRequest) (EntitySourceResponse, error) {
	src, err := c.Space.Catalog.Source(c.Context, c.Params["kind"], c.Params["id"])
	return EntitySourceResponse{Source: src}, err
}

func (h *handlers) resetEntitySource(c *Call, req LibraryDeleteRequest) (EntitySourceResponse, error) {
	src, err := c.Space.Catalog.ResetToSource(c.Context, c.Params["kind"], c.Params["id"], req.ExpectedRevision)
	return EntitySourceResponse{Source: src}, err
}

func (h *handlers) importLink(c *Call, req LinkImportRequest) (SillyTavernImportResponse, error) {
	mode, err := library.ParseMode(req.Mode)
	if err != nil {
		return SillyTavernImportResponse{}, err
	}
	result, err := c.Space.Catalog.ImportLink(c.Context, req.URL, mode)
	if err != nil {
		return SillyTavernImportResponse{}, err
	}
	return sillyTavernImportResponse(result), nil
}

func (h *handlers) checkEntityLink(c *Call, _ Empty) (EntitySourceResponse, error) {
	src, err := c.Space.Catalog.CheckLink(c.Context, c.Params["kind"], c.Params["id"])
	return EntitySourceResponse{Source: src}, err
}

func (h *handlers) updateEntityFromLink(c *Call, req LibraryDeleteRequest) (EntitySourceResponse, error) {
	src, err := c.Space.Catalog.UpdateFromLink(c.Context, c.Params["kind"], c.Params["id"], req.ExpectedRevision)
	return EntitySourceResponse{Source: src}, err
}

func (h *handlers) listTemplates(c *Call, _ NoRequest) (TemplatesResponse, error) {
	list, err := c.Space.Catalog.ListTemplates(c.Context)
	if err != nil {
		return TemplatesResponse{}, err
	}
	return TemplatesResponse{Universes: list.Universes, Characters: list.Characters, Lorebooks: list.Lorebooks, Warnings: list.Warnings, ChoicePending: list.ChoicePending}, nil
}

func (h *handlers) templatePicture(c *Call, _ NoRequest) error {
	header := c.ResponseWriter.Header()
	header.Set("Cache-Control", "no-store")
	data, mime, err := c.Space.Catalog.TemplatePicture(c.Params["kind"], c.Params["name"])
	if err != nil {
		return err
	}
	header.Set("Cache-Control", "private, max-age=3600")
	header.Set("Content-Type", mime)
	header.Set("Content-Length", strconv.Itoa(len(data)))
	c.ResponseWriter.WriteHeader(http.StatusOK)
	_, err = c.ResponseWriter.Write(data)
	return err
}

func (h *handlers) importTemplates(c *Call, req TemplatesImportRequest) (TemplatesImportResponse, error) {
	mode, err := library.ParseMode(req.Mode)
	if err != nil {
		return TemplatesImportResponse{}, err
	}
	res, err := c.Space.Catalog.ImportTemplates(c.Context, catalog.TemplateImportRequest{
		Universes: req.Universes, Characters: req.Characters, Lorebooks: req.Lorebooks, Mode: mode,
	})
	if err != nil {
		return TemplatesImportResponse{}, err
	}
	return TemplatesImportResponse{Tally: res.Tally, Unresolved: res.Unresolved, Warnings: res.Warnings}, nil
}

func (h *handlers) listUniverses(c *Call, _ NoRequest) (UniversesResponse, error) {
	items, err := c.Space.Universes.List(c.Context)
	if err != nil {
		return UniversesResponse{}, err
	}
	items, favorites, err := listQuery(c, bundle.KindUniverse, items, func(x universe.Card) library.ListKey {
		return library.ListKey{ID: x.ID, Name: x.DisplayName, Tags: x.Tags, Created: x.CreatedAt, Updated: x.UpdatedAt}
	})
	if err != nil {
		return UniversesResponse{}, err
	}
	for i := range items {
		items[i] = withUniverseLorebookSize(c, items[i])
	}
	return UniversesResponse{Universes: items, FavoriteIDs: favorites}, nil
}

func (h *handlers) createUniverse(c *Call, req universe.CardInput) (UniverseResponse, error) {
	card, err := c.Space.Universes.Create(c.Context, req)
	if err != nil {
		return UniverseResponse{}, err
	}
	return UniverseResponse{Universe: withUniverseLorebookSize(c, card)}, nil
}

func (h *handlers) getUniverse(c *Call, _ NoRequest) (UniverseResponse, error) {
	card, err := c.Space.Universes.Get(c.Context, c.Params["id"])
	if err != nil {
		return UniverseResponse{}, err
	}
	return UniverseResponse{Universe: withUniverseLorebookSize(c, card)}, nil
}

func (h *handlers) updateUniverse(c *Call, req UniverseUpdateRequest) (UniverseResponse, error) {
	card, err := c.Space.UpdateUniverse(c.Context, c.Params["id"], req.ExpectedRevision, req.CardInput, req.RenamedScenarios)
	if err != nil {
		return UniverseResponse{}, err
	}
	return UniverseResponse{Universe: withUniverseLorebookSize(c, card)}, nil
}

func (h *handlers) deleteUniverse(c *Call, req LibraryDeleteRequest) (Empty, error) {
	if err := c.Space.Universes.Delete(c.Context, c.Params["id"], req.ExpectedRevision); err != nil {
		return Empty{}, err
	}
	return Empty{}, nil
}

func (h *handlers) addUniverseCharacters(c *Call, req UniverseCharactersAddRequest) (BundleImportResponse, error) {
	res, err := c.Space.Catalog.AddUniverseCharacters(c.Context, c.Params["id"], req.Keys)
	if err != nil {
		return BundleImportResponse{}, err
	}
	return BundleImportResponse{Tally: res.Tally, Results: res.Results, Unresolved: res.Unresolved}, nil
}

func (h *handlers) listCharacters(c *Call, _ NoRequest) (CharactersResponse, error) {
	items, err := c.Space.Characters.List(c.Context)
	if err != nil {
		return CharactersResponse{}, err
	}
	items, favorites, err := listQuery(c, bundle.KindCharacter, items, func(x character.Sheet) library.ListKey {
		return library.ListKey{ID: x.ID, Name: x.DisplayName, Tags: x.Tags, Created: x.CreatedAt, Updated: x.UpdatedAt}
	})
	if err != nil {
		return CharactersResponse{}, err
	}
	return CharactersResponse{Characters: items, FavoriteIDs: favorites}, nil
}

func (h *handlers) createCharacter(c *Call, req character.SheetInput) (CharacterResponse, error) {
	sheet, err := c.Space.Characters.Create(c.Context, req)
	if err != nil {
		return CharacterResponse{}, err
	}
	return CharacterResponse{Character: sheet}, nil
}

func (h *handlers) getCharacter(c *Call, _ NoRequest) (CharacterResponse, error) {
	sheet, err := c.Space.Characters.Get(c.Context, c.Params["id"])
	if err != nil {
		return CharacterResponse{}, err
	}
	return CharacterResponse{Character: sheet}, nil
}

func (h *handlers) updateCharacter(c *Call, req CharacterUpdateRequest) (CharacterResponse, error) {
	sheet, err := c.Space.Characters.Update(c.Context, c.Params["id"], req.ExpectedRevision, req.SheetInput)
	if err != nil {
		return CharacterResponse{}, err
	}
	return CharacterResponse{Character: sheet}, nil
}

func (h *handlers) deleteCharacter(c *Call, req LibraryDeleteRequest) (Empty, error) {
	if err := c.Space.Characters.Delete(c.Context, c.Params["id"], req.ExpectedRevision); err != nil {
		return Empty{}, err
	}
	return Empty{}, nil
}

func (h *handlers) listLorebooks(c *Call, _ NoRequest) (LorebooksResponse, error) {
	items, err := c.Space.Lorebooks.ListBooks(c.Context)
	if err != nil {
		return LorebooksResponse{}, err
	}
	if err := h.withLorebookSizes(c, items); err != nil {
		return LorebooksResponse{}, err
	}
	items, favorites, err := listQuery(c, bundle.KindLorebook, items, func(x lorebook.Book) library.ListKey {
		return library.ListKey{ID: x.ID, Name: x.DisplayName, Tags: x.Tags, Created: x.CreatedAt, Updated: x.UpdatedAt}
	})
	if err != nil {
		return LorebooksResponse{}, err
	}
	return LorebooksResponse{Lorebooks: items, FavoriteIDs: favorites}, nil
}

func (h *handlers) createLorebook(c *Call, req lorebook.BookInput) (LorebookResponse, error) {
	book, err := c.Space.Lorebooks.CreateBook(c.Context, req)
	if err != nil {
		return LorebookResponse{}, err
	}
	book.Size = h.lorebookSize(c, book.ID)
	return LorebookResponse{Lorebook: book}, nil
}

func (h *handlers) getLorebook(c *Call, _ NoRequest) (LorebookDetailResponse, error) {
	book, err := c.Space.Lorebooks.GetBook(c.Context, c.Params["id"])
	if err != nil {
		return LorebookDetailResponse{}, err
	}
	entries, err := c.Space.Lorebooks.ListEntries(c.Context, book.ID)
	if err != nil {
		return LorebookDetailResponse{}, err
	}
	book.Size = h.lorebookSize(c, book.ID)
	return LorebookDetailResponse{Lorebook: book, Entries: entries}, nil
}

func (h *handlers) updateLorebook(c *Call, req LorebookUpdateRequest) (LorebookResponse, error) {
	book, err := c.Space.Lorebooks.UpdateBook(c.Context, c.Params["id"], req.ExpectedRevision, req.BookInput)
	if err != nil {
		return LorebookResponse{}, err
	}
	book.Size = h.lorebookSize(c, book.ID)
	return LorebookResponse{Lorebook: book}, nil
}

func (h *handlers) deleteLorebook(c *Call, req LibraryDeleteRequest) (Empty, error) {
	if err := c.Space.Lorebooks.DeleteBook(c.Context, c.Params["id"], req.ExpectedRevision); err != nil {
		return Empty{}, err
	}
	return Empty{}, nil
}

func (h *handlers) listLorebookEntries(c *Call, _ NoRequest) (LorebookEntriesResponse, error) {
	entries, err := c.Space.Lorebooks.ListEntries(c.Context, c.Params["id"])
	if err != nil {
		return LorebookEntriesResponse{}, err
	}
	return LorebookEntriesResponse{Entries: entries}, nil
}

func (h *handlers) createLorebookEntry(c *Call, req lorebook.EntryInput) (LorebookEntryResponse, error) {
	entry, err := c.Space.Lorebooks.CreateEntry(c.Context, c.Params["id"], req)
	if err != nil {
		return LorebookEntryResponse{}, err
	}
	return LorebookEntryResponse{Entry: entry, Size: h.lorebookSize(c, entry.BookID)}, nil
}

func (h *handlers) updateLorebookEntry(c *Call, req LorebookEntryUpdateRequest) (LorebookEntryResponse, error) {
	entry, err := c.Space.Lorebooks.UpdateEntry(c.Context, c.Params["id"], c.Params["entryId"], req.ExpectedRevision,
		lorebook.EntryUpdate{Key: req.Key, Position: req.Position, Spec: req.Spec})
	if err != nil {
		return LorebookEntryResponse{}, err
	}
	return LorebookEntryResponse{Entry: entry, Size: h.lorebookSize(c, entry.BookID)}, nil
}

func (h *handlers) deleteLorebookEntry(c *Call, req LibraryDeleteRequest) (LorebookEntryDeleteResponse, error) {
	if err := c.Space.Lorebooks.DeleteEntry(c.Context, c.Params["id"], c.Params["entryId"], req.ExpectedRevision); err != nil {
		return LorebookEntryDeleteResponse{}, err
	}
	return LorebookEntryDeleteResponse{Size: h.lorebookSize(c, strings.TrimSpace(c.Params["id"]))}, nil
}

func (h *handlers) reorderLorebookEntries(c *Call, req LorebookEntriesReorderRequest) (LorebookEntriesResponse, error) {
	bookID := c.Params["id"]
	book, err := c.Space.Lorebooks.GetBook(c.Context, bookID)
	if err != nil {
		return LorebookEntriesResponse{}, err
	}
	if book.Revision != req.ExpectedRevision {
		return LorebookEntriesResponse{}, apperr.Conflict("lorebook revision conflict", book)
	}
	entries, err := c.Space.Lorebooks.ListEntries(c.Context, book.ID)
	if err != nil {
		return LorebookEntriesResponse{}, err
	}
	if err := validateEntryReorder(req.EntryIDs, entries); err != nil {
		return LorebookEntriesResponse{}, err
	}
	updated, err := c.Space.Lorebooks.ReorderEntries(c.Context, book.ID, req.EntryIDs, req.ExpectedRevision)
	if err != nil {
		return LorebookEntriesResponse{}, err
	}
	return LorebookEntriesResponse{Entries: updated}, nil
}

func validateEntryReorder(ids []string, entries []lorebook.EntryRecord) error {
	if len(ids) != len(entries) {
		return apperr.Validation("entry_ids must list every entry id exactly once", "entry_ids")
	}
	known := make(map[string]bool, len(entries))
	for _, entry := range entries {
		known[entry.ID] = true
	}
	seen := make(map[string]bool, len(ids))
	for _, raw := range ids {
		id := strings.TrimSpace(raw)
		if id == "" || !known[id] {
			return apperr.Validation("unknown lorebook entry id", raw)
		}
		if seen[id] {
			return apperr.Validation("duplicate lorebook entry id", id)
		}
		seen[id] = true
	}
	return nil
}

func (h *handlers) listPromptbook(c *Call, _ NoRequest) (PromptbookEntriesResponse, error) {
	items, err := c.Space.Promptbook.List(c.Context)
	if err != nil {
		return PromptbookEntriesResponse{}, err
	}
	items, favorites, err := listQuery(c, bundle.KindPromptbook, items, func(x promptbook.Entry) library.ListKey {
		return library.ListKey{ID: x.ID, Name: x.DisplayName, Tags: x.Tags, Created: x.CreatedAt, Updated: x.UpdatedAt}
	})
	if err != nil {
		return PromptbookEntriesResponse{}, err
	}
	return PromptbookEntriesResponse{Entries: items, FavoriteIDs: favorites}, nil
}

func (h *handlers) createPromptbook(c *Call, req promptbook.Input) (PromptbookEntryResponse, error) {
	entry, err := c.Space.Promptbook.Create(c.Context, req)
	if err != nil {
		return PromptbookEntryResponse{}, err
	}
	return PromptbookEntryResponse{Entry: entry}, nil
}

func (h *handlers) getPromptbook(c *Call, _ NoRequest) (PromptbookEntryResponse, error) {
	entry, err := c.Space.Promptbook.Get(c.Context, c.Params["id"])
	if err != nil {
		return PromptbookEntryResponse{}, err
	}
	return PromptbookEntryResponse{Entry: entry}, nil
}

func (h *handlers) updatePromptbook(c *Call, req PromptbookUpdateRequest) (PromptbookEntryResponse, error) {
	entry, err := c.Space.Promptbook.Update(c.Context, c.Params["id"], req.ExpectedRevision, req.Input)
	if err != nil {
		return PromptbookEntryResponse{}, err
	}
	return PromptbookEntryResponse{Entry: entry}, nil
}

func (h *handlers) deletePromptbook(c *Call, req LibraryDeleteRequest) (Empty, error) {
	if err := c.Space.Promptbook.Delete(c.Context, c.Params["id"], req.ExpectedRevision); err != nil {
		return Empty{}, err
	}
	return Empty{}, nil
}

func (h *handlers) listQuickReplies(c *Call, _ NoRequest) (QuickRepliesResponse, error) {
	entries, err := c.Space.QuickReplies.List(c.Context)
	if err != nil {
		return QuickRepliesResponse{}, err
	}
	return QuickRepliesResponse{Entries: entries}, nil
}

func (h *handlers) createQuickReply(c *Call, req quickreply.Input) (QuickReplyResponse, error) {
	entry, err := c.Space.QuickReplies.Create(c.Context, req)
	if err != nil {
		return QuickReplyResponse{}, err
	}
	return QuickReplyResponse{Entry: entry}, nil
}

func (h *handlers) updateQuickReply(c *Call, req QuickReplyUpdateRequest) (QuickReplyResponse, error) {
	entry, err := c.Space.QuickReplies.Update(c.Context, c.Params["id"], req.ExpectedRevision, req.Input)
	if err != nil {
		return QuickReplyResponse{}, err
	}
	return QuickReplyResponse{Entry: entry}, nil
}

func (h *handlers) deleteQuickReply(c *Call, req LibraryDeleteRequest) (Empty, error) {
	if err := c.Space.QuickReplies.Delete(c.Context, c.Params["id"], req.ExpectedRevision); err != nil {
		return Empty{}, err
	}
	return Empty{}, nil
}

func (h *handlers) reorderQuickReplies(c *Call, req QuickReplyReorderRequest) (QuickRepliesResponse, error) {
	entries, err := c.Space.QuickReplies.Reorder(c.Context, req.IDs)
	if err != nil {
		return QuickRepliesResponse{}, err
	}
	return QuickRepliesResponse{Entries: entries}, nil
}

func (h *handlers) exportBundle(c *Call, _ NoRequest) (bundle.JSONBundle, error) {
	out, filename, err := c.Space.Catalog.ExportJSON(c.Context, c.Params["kind"], c.Params["id"])
	if err != nil {
		return bundle.JSONBundle{}, err
	}
	setAttachment(c, filename)
	return out, nil
}

func setAttachment(c *Call, filename string) {
	c.ResponseWriter.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", filename))
}

func (h *handlers) exportChatLorebook(c *Call, _ NoRequest) (bundle.JSONBundle, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return bundle.JSONBundle{}, err
	}
	out, filename, err := c.Space.Catalog.ExportChatLorebook(c.Context, chatID)
	if err != nil {
		return bundle.JSONBundle{}, err
	}
	setAttachment(c, filename)
	return out, nil
}

func (h *handlers) copyChatLorebook(c *Call, _ NoRequest) (BundleImportResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return BundleImportResponse{}, err
	}
	res, err := c.Space.Catalog.CopyChatLorebook(c.Context, chatID)
	if err != nil {
		return BundleImportResponse{}, err
	}
	return BundleImportResponse{Tally: res.Tally, Results: res.Results, Unresolved: res.Unresolved}, nil
}

func (h *handlers) exportArchive(c *Call, _ NoRequest) error {
	kind := c.Params["kind"]
	id := c.Params["id"]
	query := c.Request.URL.Query()
	data, filename, err := c.Space.Catalog.ExportArchiveWith(c.Context, kind, id, catalog.ArchiveExport{
		Music: query.Get("music") == "1", NoPictures: query.Get("pictures") == "0",
	})
	if err != nil {
		return err
	}
	w := c.ResponseWriter
	w.Header().Set("Content-Type", bundle.ArchiveContentType)
	setAttachment(c, filename)
	w.WriteHeader(http.StatusOK)
	_, err = w.Write(data)
	return err
}

func (h *handlers) importBundle(c *Call, req BundleImportRequest) (BundleImportResponse, error) {
	mode, err := library.ParseMode(req.Mode)
	if err != nil {
		return BundleImportResponse{}, err
	}
	if (req.Bundle == nil) == (req.Text == "") {
		return BundleImportResponse{}, apperr.Validation("invalid import request", "send either bundle or text")
	}
	in := req.Bundle
	if in == nil {
		file, err := bundle.DecodeFile([]byte(req.Text))
		if err != nil {
			return BundleImportResponse{}, err
		}
		in = &file
	}
	res, err := c.Space.Catalog.ImportBundle(c.Context, *in, mode, catalog.FileSource(req.File))
	if err != nil {
		return BundleImportResponse{}, err
	}
	return BundleImportResponse{Tally: res.Tally, Results: res.Results, Unresolved: res.Unresolved}, nil
}

func (h *handlers) importArchive(c *Call, _ NoRequest) error {
	mode, err := library.ParseMode(c.Request.URL.Query().Get("mode"))
	if err != nil {
		return err
	}
	mediaType, _, err := rawBodyContentType(c)
	if err != nil {
		return err
	}
	switch mediaType {
	case "", bundle.ArchiveContentType, "application/x-zip-compressed", "application/octet-stream":
	default:
		return newStatusError(http.StatusUnsupportedMediaType, apperr.CodeValidation,
			"Content-Type must be application/zip or application/octet-stream", nil)
	}
	raw, err := readRawBody(c, 0)
	if err != nil {
		return err
	}
	res, err := c.Space.Catalog.ImportArchive(c.Context, raw, mode, catalog.FileSource(c.Request.URL.Query().Get("file")))
	if err != nil {
		return err
	}
	writeJSON(c.ResponseWriter, BundleImportResponse{Tally: res.Tally, Results: res.Results, Unresolved: res.Unresolved})
	return nil
}

func sharedRoot(c *Call) string {
	root := strings.TrimSpace(c.Request.URL.Query().Get("root"))
	if root == "" {
		return sharing.RootPublic
	}
	return root
}

func (h *handlers) listSharedFiles(c *Call, _ NoRequest) (SharedFilesResponse, error) {
	files, err := c.Space.Sharing.List(c.Context, sharedRoot(c))
	if err != nil {
		return SharedFilesResponse{}, err
	}
	return SharedFilesResponse{Files: files}, nil
}

func (h *handlers) readSharedFile(c *Call, _ NoRequest) error {
	name := c.Params["name"]
	w := c.ResponseWriter
	// Shared drop-folder content is private and never cached (success or
	// error responses).
	w.Header().Set("Cache-Control", "private, no-store")
	data, err := c.Space.Sharing.Read(c.Context, sharedRoot(c), name)
	if err != nil {
		return err
	}
	contentType := "application/octet-stream"
	switch strings.ToLower(filepath.Ext(name)) {
	case ".json":
		contentType = "application/json"
	case ".md", ".txt":
		contentType = "text/plain; charset=utf-8"
	case bundle.ArchiveExt:
		contentType = bundle.ArchiveContentType
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	w.WriteHeader(http.StatusOK)
	_, err = w.Write(data)
	return err
}

// listQuery applies the shared favorite/tag/sort query parameters.
func listQuery[T any](c *Call, kind string, items []T, key func(T) library.ListKey) ([]T, []string, error) {
	q, err := library.ParseListQuery(c.Request.URL.Query())
	if err != nil {
		return nil, nil, err
	}
	favorites, err := c.Space.Catalog.Favorites(c.Context, kind)
	if err != nil {
		return nil, nil, err
	}
	out, ids := library.ApplyList(items, q, favorites, key)
	return out, ids, nil
}
