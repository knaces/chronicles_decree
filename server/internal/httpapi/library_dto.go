package httpapi

import (
	"encoding/json"

	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/catalog"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/promptbook"
	"chronicles-decree/server/internal/quickreply"
	"chronicles-decree/server/internal/sharing"
	"chronicles-decree/server/internal/universe"
)

// TemplatesResponse is GET /library/templates.
type TemplatesResponse struct {
	Universes  []catalog.TemplateItem `json:"universes"`
	Characters []catalog.TemplateItem `json:"characters"`
	Lorebooks  []catalog.TemplateItem `json:"lorebooks"`
	Warnings   []string               `json:"warnings"`
	// ChoicePending: the profile is new; ask what it starts with. Any
	// successful template import answers it, also an empty one.
	ChoicePending bool `json:"choice_pending"`
}

// TemplatesImportRequest is POST /library/templates/import.
type TemplatesImportRequest struct {
	Universes  []string `json:"universes"`
	Characters []string `json:"characters"`
	Lorebooks  []string `json:"lorebooks"`
	Mode       string   `json:"mode"`
}

// TemplatesImportResponse is the POST /library/templates/import response.
type TemplatesImportResponse struct {
	Tally      library.Tally `json:"tally"`
	Unresolved []string      `json:"unresolved"`
	Warnings   []string      `json:"warnings"`
}

// UniversesResponse is GET /universes.
type UniversesResponse struct {
	Universes []universe.Card `json:"universes"`
	// FavoriteIDs are the favorites among the listed items.
	FavoriteIDs []string `json:"favorite_ids,omitempty"`
}

// UniverseResponse is POST /universes and GET/PUT /universes/{id}.
type UniverseResponse struct {
	Universe universe.Card `json:"universe"`
}

// UniverseCharactersAddRequest is POST /universes/{id}/characters/add. Results
// follow the order of the keys.
type UniverseCharactersAddRequest struct {
	Keys []string `json:"keys"`
}

// UniverseUpdateRequest is PUT /universes/{id}.
type UniverseUpdateRequest struct {
	ExpectedRevision int64 `json:"expected_revision"`
	// RenamedScenarios maps the stored name of a scenario to its new one, so the
	// chats that play it follow. It is not part of the card.
	RenamedScenarios map[string]string `json:"renamed_scenarios,omitempty"`
	universe.CardInput
}

// CharactersResponse is GET /characters.
type CharactersResponse struct {
	Characters []character.Sheet `json:"characters"`
	// FavoriteIDs are the favorites among the listed items.
	FavoriteIDs []string `json:"favorite_ids,omitempty"`
}

// CharacterResponse is POST /characters and GET/PUT /characters/{id}.
type CharacterResponse struct {
	Character character.Sheet `json:"character"`
}

// CharacterUpdateRequest is PUT /characters/{id}.
type CharacterUpdateRequest struct {
	ExpectedRevision int64 `json:"expected_revision"`
	character.SheetInput
}

// LibraryDeleteRequest is the DELETE body for entity routes, and the body of
// other changes that need only the revision.
type LibraryDeleteRequest struct {
	ExpectedRevision int64 `json:"expected_revision"`
}

// LorebooksResponse is GET /lorebooks.
type LorebooksResponse struct {
	Lorebooks []lorebook.Book `json:"lorebooks"`
	// FavoriteIDs are the favorites among the listed items.
	FavoriteIDs []string `json:"favorite_ids,omitempty"`
}

// LorebookResponse is POST /lorebooks and PUT /lorebooks/{id}.
type LorebookResponse struct {
	Lorebook lorebook.Book `json:"lorebook"`
}

// LorebookDetailResponse is GET /lorebooks/{id}.
type LorebookDetailResponse struct {
	Lorebook lorebook.Book          `json:"lorebook"`
	Entries  []lorebook.EntryRecord `json:"entries"`
}

// LorebookUpdateRequest is PUT /lorebooks/{id}.
type LorebookUpdateRequest struct {
	ExpectedRevision int64 `json:"expected_revision"`
	lorebook.BookInput
}

// LorebookEntriesResponse is GET/POST /lorebooks/{id}/entries and
// POST /lorebooks/{id}/entries/reorder.
type LorebookEntriesResponse struct {
	Entries []lorebook.EntryRecord `json:"entries"`
}

// LorebookEntriesReorderRequest is POST /lorebooks/{id}/entries/reorder.
// EntryIDs must be a complete permutation of the book's entry ids.
type LorebookEntriesReorderRequest struct {
	ExpectedRevision int64    `json:"expected_revision"`
	EntryIDs         []string `json:"entry_ids"`
}

// LorebookEntryResponse is POST /lorebooks/{id}/entries and PUT entry. Size is
// the book's after the save.
type LorebookEntryResponse struct {
	Entry lorebook.EntryRecord `json:"entry"`
	Size  *lore.BookSize       `json:"size,omitempty"`
}

// LorebookEntryDeleteResponse is the DELETE entry response of library and chat
// lorebooks. Size is the book's without the entry.
type LorebookEntryDeleteResponse struct {
	Size *lore.BookSize `json:"size,omitempty"`
}

// LorebookEntryUpdateRequest is PUT /lorebooks/{id}/entries/{entryId}.
type LorebookEntryUpdateRequest struct {
	ExpectedRevision int64           `json:"expected_revision"`
	Key              *string         `json:"key,omitempty"`
	Position         *int            `json:"position,omitempty"`
	Spec             json.RawMessage `json:"spec,omitempty"`
}

// PromptbookEntriesResponse is GET /promptbook.
type PromptbookEntriesResponse struct {
	Entries []promptbook.Entry `json:"entries"`
	// FavoriteIDs are the favorites among the listed items.
	FavoriteIDs []string `json:"favorite_ids,omitempty"`
}

// PromptbookEntryResponse is POST /promptbook and GET/PUT /promptbook/{id}.
type PromptbookEntryResponse struct {
	Entry promptbook.Entry `json:"entry"`
}

// PromptbookUpdateRequest is PUT /promptbook/{id}.
type PromptbookUpdateRequest struct {
	ExpectedRevision int64 `json:"expected_revision"`
	promptbook.Input
}

// QuickRepliesResponse is GET /quick-replies and POST /quick-replies/reorder.
type QuickRepliesResponse struct {
	Entries []quickreply.QuickReply `json:"entries"`
}

// QuickReplyResponse is POST /quick-replies and PUT /quick-replies/{id}.
type QuickReplyResponse struct {
	Entry quickreply.QuickReply `json:"entry"`
}

// QuickReplyUpdateRequest is PUT /quick-replies/{id}.
type QuickReplyUpdateRequest struct {
	ExpectedRevision int64 `json:"expected_revision"`
	quickreply.Input
}

// QuickReplyReorderRequest is POST /quick-replies/reorder.
type QuickReplyReorderRequest struct {
	IDs []string `json:"ids"`
}

// BundleImportRequest is POST /bundles/import.
// Either Bundle or Text is set. Text is a bundle file as written, which may
// hold comments and <<< >>> text blocks.
type BundleImportRequest struct {
	Mode   string             `json:"mode"`
	Bundle *bundle.JSONBundle `json:"bundle,omitempty"`
	Text   string             `json:"text,omitempty"`
	// File is the name of the file, remembered as the source.
	File string `json:"file,omitempty"`
}

// LinkImportRequest imports the card file at a public http or https address.
type LinkImportRequest struct {
	URL  string `json:"url"`
	Mode string `json:"mode"`
}

// EntitySourceResponse is GET /library/sources/{kind}/{id} and its changes.
type EntitySourceResponse struct {
	Source catalog.EntitySource `json:"source"`
}

// BundleImportResponse is the JSON bundle/archive import response.
type BundleImportResponse struct {
	Tally      library.Tally    `json:"tally"`
	Results    []catalog.Result `json:"results"`
	Unresolved []string         `json:"unresolved"`
}

// SharedFilesResponse is GET /shared-files.
type SharedFilesResponse struct {
	Files []sharing.FileInfo `json:"files"`
}

// SharedFileResponse is the file written by PUT /shared-files/{name} and
// POST /shared-files/export.
type SharedFileResponse struct {
	File sharing.FileInfo `json:"file"`
}

// SharedExportRequest is POST /shared-files/export. Root defaults to public,
// format to json.
type SharedExportRequest struct {
	Root      string `json:"root,omitempty"`
	Kind      string `json:"kind"`
	ID        string `json:"id"`
	Format    string `json:"format,omitempty"`
	Overwrite bool   `json:"overwrite,omitempty"`
}

// FavoriteRequest is PUT /{kind}/{id}/favorite and its response.
type FavoriteRequest struct {
	Favorite bool `json:"favorite"`
}
