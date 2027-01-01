package httpapi

import (
	"encoding/json"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/lore"
)

// Chat is the public chat registry view.
type Chat struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	CreatedAt int64  `json:"created_at"`
	UpdatedAt int64  `json:"updated_at"`
	Revision  int64  `json:"revision"`
	// ActiveAt is the last change to the messages; lists sort by it.
	ActiveAt int64 `json:"active_at"`
	// Preview describes the chat in lists, without opening it.
	Preview chat.Preview `json:"preview"`
	// Unreadable says why the chat cannot be opened (older, newer, damaged).
	Unreadable string `json:"unreadable,omitempty"`
}

// ChatRowMeta is the public committed-row metadata subset.
type ChatRowMeta struct {
	Phase      string   `json:"phase,omitempty"`
	JobID      string   `json:"job_id,omitempty"`
	Expression string   `json:"expression,omitempty"`
	Choices    []string `json:"choices,omitempty"`
	// CutOff is set when a length limit ended the text.
	CutOff bool `json:"cut_off,omitempty"`
	// Pictures are the ids of the automatic pictures made for this version of the
	// reply; another version has its own.
	Pictures []string `json:"pictures,omitempty"`
	// Background is what the chat shows behind its messages from this row on.
	Background *chat.Background `json:"background,omitempty"`
	// Music is what the story plays from this row on.
	Music *chat.Music `json:"music,omitempty"`
	// Hidden messages stay in the chat but are never sent to a model.
	Hidden bool `json:"hidden,omitempty"`
	// Asked marks a party reply the user asked for by name; regenerating its turn
	// keeps it.
	Asked bool `json:"asked,omitempty"`
	// Renames are the lines about new names of party members after this message.
	Renames []chat.Rename `json:"renames,omitempty"`
}

// ChatRow is the public committed chat row view. Summary/compression columns
// stay internal to the chat manager.
type ChatRow struct {
	ID          string      `json:"id"`
	Position    int64       `json:"position"`
	Parent      string      `json:"parent"`
	Role        string      `json:"role"`
	Author      string      `json:"author"`
	MemberID    string      `json:"member_id"`
	Text        string      `json:"text"`
	Origin      string      `json:"origin"`
	Meta        ChatRowMeta `json:"meta"`
	TurnOrdinal int         `json:"turn_ordinal"`
	// Variants are all texts of a reply with alternatives (empty otherwise);
	// variants[variant_index] equals text.
	Variants     []string `json:"variants"`
	VariantIndex int      `json:"variant_index"`
	CreatedAt    int64    `json:"created_at"`
	UpdatedAt    int64    `json:"updated_at"`
	Revision     int64    `json:"revision"`
}

// ChatSettings is the sparse chat settings aggregate view.
type ChatSettings struct {
	Values    map[string]any `json:"values"`
	Revision  int64          `json:"revision"`
	UpdatedAt int64          `json:"updated_at"`
}

// ChatSearchHit is one committed-row search hit with its owning chat id.
type ChatSearchHit struct {
	ChatID string  `json:"chat_id"`
	Row    ChatRow `json:"row"`
	// Snippet is the matched excerpt of a query search; absent when browsing.
	Snippet []ChatSearchSnippetPart `json:"snippet,omitempty"`
}

// ChatSearchSnippetPart is one run of a search excerpt.
type ChatSearchSnippetPart struct {
	Text  string `json:"text"`
	Match bool   `json:"match"`
}

// ChatLorebookEntry is one entry in a chat lorebook.
type ChatLorebookEntry struct {
	ID       string          `json:"id"`
	Key      string          `json:"key"`
	Position int             `json:"position"`
	Spec     json.RawMessage `json:"spec"`
	// CharacterID is the character the entry is about, empty for none. It is
	// not sent while that character is not in the party.
	CharacterID string `json:"character_id"`
	CreatedAt   int64  `json:"created_at"`
	UpdatedAt   int64  `json:"updated_at"`
	Revision    int64  `json:"revision"`
}

// StarredEntry is one starred entry reference with derived entry title/text and
// missing status for dangling pins.
type StarredEntry struct {
	ID         string `json:"id"`
	EntryID    string `json:"entry_id"`
	LorebookID string `json:"lorebook_id"`
	BookScope  string `json:"book_scope"`
	Position   int    `json:"position"`
	Enabled    bool   `json:"enabled"`
	Comment    string `json:"comment"`
	Title      string `json:"title"`
	Text       string `json:"text"`
	Missing    bool   `json:"missing"`
	CreatedAt  int64  `json:"created_at"`
	UpdatedAt  int64  `json:"updated_at"`
	Revision   int64  `json:"revision"`
}

// ChatCreateRequest is POST /chats.
type ChatCreateRequest struct {
	Name string `json:"name"`
	// Type is story or party and never changes. Absent is a story.
	Type           string   `json:"type,omitempty"`
	UniverseID     string   `json:"universe_id"`
	Scenario       string   `json:"scenario"`
	ConnectionID   string   `json:"connection_id"`
	PromptbookRefs []string `json:"promptbook_refs"`
	LorebookRefs   []string `json:"lorebook_refs,omitempty"`
	GreetingIndex  *int     `json:"greeting_index,omitempty"`
	// PartyCharacterIDs are library characters that join the party.
	PartyCharacterIDs []string `json:"party_character_ids,omitempty"`
	// UserCharacterID is the library character the user plays. Absent takes the
	// default persona of the profile, empty is no persona.
	UserCharacterID *string `json:"user_character_id,omitempty"`
	// UniverseCharacters are keys of characters bundled with the universe. They
	// are copied into the library and join the party after the others. Absent
	// takes the default of the card.
	UniverseCharacters []string `json:"universe_characters,omitempty"`
	// UniverseLorebook switches the universe's own lorebook for this chat.
	// Absent takes the default of the card.
	UniverseLorebook *bool `json:"universe_lorebook,omitempty"`
	// Settings are values for settings a new chat copies from the profile, taken
	// instead of the profile's, and the switches toggles.instructions and
	// toggles.lore_entries. An instruction of a picked universe character is
	// named universe:<key>/<name>. The connection has its own field.
	Settings map[string]any `json:"settings,omitempty"`
}

// ChatUpdateRequest is PUT /chats/{id}.
type ChatUpdateRequest struct {
	ExpectedRevision int64  `json:"expected_revision"`
	Name             string `json:"name"`
}

// ChatDeleteRequest is DELETE /chats/{id}.
type ChatDeleteRequest struct {
	ExpectedRevision int64 `json:"expected_revision"`
}

// ChatRowEditRequest is PUT /chats/{id}/rows/{rowID}.
type ChatRowEditRequest struct {
	ExpectedRevision int64  `json:"expected_revision"`
	Text             string `json:"text"`
}

// ChatRowHiddenRequest is PUT /chats/{id}/rows/{rowID}/hidden.
type ChatRowHiddenRequest struct {
	ExpectedRevision int64 `json:"expected_revision"`
	Hidden           bool  `json:"hidden"`
}

// ChatRowCompressedRequest is PUT /chats/{id}/rows/{rowID}/compressed.
type ChatRowCompressedRequest struct {
	Text string `json:"text"`
}

// ChatRowCompressedResponse is the compressed text of a row, empty when it has
// none. Model names what wrote it; "command" is the user or a command.
type ChatRowCompressedResponse struct {
	Text  string `json:"text"`
	Model string `json:"model"`
}

// ChatRowVariantRequest is POST /chats/{id}/rows/{rowID}/variants/select and
// remove.
type ChatRowVariantRequest struct {
	ExpectedRevision int64 `json:"expected_revision"`
	Index            int   `json:"index"`
}

// ChatRowDeleteRequest is DELETE /chats/{id}/rows/{rowID}.
type ChatRowDeleteRequest struct {
	ExpectedRevision int64 `json:"expected_revision"`
}

// ChatRowDeleteRangeRequest is POST /chats/{id}/rows/delete-range.
type ChatRowDeleteRangeRequest struct {
	StartRowID string `json:"start_row_id"`
	EndRowID   string `json:"end_row_id"`
}

// ChatRowMoveRequest is POST /chats/{id}/rows/{rowID}/move.
type ChatRowMoveRequest struct {
	BeforeRowID string `json:"before_row_id"`
	AfterRowID  string `json:"after_row_id"`
}

// ChatBranchRequest is POST /chats/{id}/branch.
type ChatBranchRequest struct {
	ThroughRowID string `json:"through_row_id"`
	Name         string `json:"name"`
}

// ChatSettingsPatchRequest is PATCH /chats/{id}/settings.
type ChatSettingsPatchRequest struct {
	ExpectedRevision int64          `json:"expected_revision"`
	Patch            map[string]any `json:"patch,omitempty"`
	Clear            []string       `json:"clear,omitempty"`
}

// ChatLorebookEntryCreateRequest is POST /chats/{id}/lorebook/entries.
type ChatLorebookEntryCreateRequest struct {
	Key         string          `json:"key"`
	Position    int             `json:"position"`
	Spec        json.RawMessage `json:"spec"`
	CharacterID string          `json:"character_id,omitempty"`
}

// ChatLorebookEntryUpdateRequest is PUT /chats/{id}/lorebook/entries/{entryID}.
type ChatLorebookEntryUpdateRequest struct {
	ExpectedRevision int64           `json:"expected_revision"`
	Key              string          `json:"key"`
	Position         int             `json:"position"`
	Spec             json.RawMessage `json:"spec"`
	CharacterID      string          `json:"character_id,omitempty"`
}

// ChatLorebookEntryDeleteRequest is DELETE /chats/{id}/lorebook/entries/{entryID}.
type ChatLorebookEntryDeleteRequest struct {
	ExpectedRevision int64 `json:"expected_revision"`
}

// StarredCreateRequest is POST /chats/{id}/starred.
type StarredCreateRequest struct {
	ID         string `json:"id,omitempty"`
	EntryID    string `json:"entry_id"`
	LorebookID string `json:"lorebook_id"`
	BookScope  string `json:"book_scope"`
	Title      string `json:"title"`
	Text       string `json:"text"`
	Comment    string `json:"comment"`
	// CharacterID links a new note to a character.
	CharacterID string `json:"character_id,omitempty"`
	Position    *int   `json:"position,omitempty"`
	Enabled     *bool  `json:"enabled,omitempty"`
}

// StarredPatchRequest is PATCH /chats/{id}/starred/{noteID}.
type StarredPatchRequest struct {
	ExpectedRevision int64   `json:"expected_revision"`
	Title            *string `json:"title,omitempty"`
	Text             *string `json:"text,omitempty"`
	Comment          *string `json:"comment,omitempty"`
	Position         *int    `json:"position,omitempty"`
	Enabled          *bool   `json:"enabled,omitempty"`
}

// StarredDeleteRequest is DELETE /chats/{id}/starred/{noteID}.
type StarredDeleteRequest struct {
	ExpectedRevision int64 `json:"expected_revision"`
	// WithEntry deletes the entry of the chat's lorebook too, not only its star.
	WithEntry bool `json:"with_entry,omitempty"`
}

// StarredReorderRequest is POST /chats/{id}/starred/reorder.
type StarredReorderRequest struct {
	IDs []string `json:"ids"`
}

// ChatListResponse is GET /chats.
type ChatListResponse struct {
	Chats []Chat `json:"chats"`
}

// ChatResponse is POST /chats, GET /chats/{id}, PUT /chats/{id}, and POST /chats/{id}/branch.
type ChatResponse struct {
	Chat Chat `json:"chat"`
}

// ChatImageResponse is one chat image row projection in the chat state
// snapshot. Images are populated by the image owner.
type ChatImageResponse struct {
	ID           string  `json:"id"`
	Position     int64   `json:"position"`
	AnchorTurnID *string `json:"anchor_turn_id"`
	VariantOf    string  `json:"variant_of"`
	Status       string  `json:"status"`
	Origin       string  `json:"origin"`
	// ShortID and Tags are what commands and people call the picture.
	ShortID string   `json:"short_id"`
	Tags    []string `json:"tags"`
	// ReplyRowID marks an automatic picture and names the reply it was made for.
	// Each version of a reply lists its own in meta.pictures.
	ReplyRowID string `json:"reply_row_id,omitempty"`
	// Background marks a picture made to stand behind the chat, not in it.
	Background bool `json:"background,omitempty"`
	// Removed marks a picture that is no longer part of the story: the chat's
	// gallery still has it. Giving it a turn brings it back.
	Removed  bool   `json:"removed,omitempty"`
	Prompt   string `json:"prompt"`
	Negative string `json:"negative"`
	Focus    string `json:"focus"`
	Width    int    `json:"width"`
	Height   int    `json:"height"`
	// FileWidth and FileHeight are the size of the picture's file, which need not
	// be the one asked for; absent while there is none.
	FileWidth  int     `json:"file_width,omitempty"`
	FileHeight int     `json:"file_height,omitempty"`
	Seed       int64   `json:"seed"`
	Steps      int     `json:"steps"`
	Cfg        float64 `json:"cfg"`
	Provider   string  `json:"provider"`
	Model      string  `json:"model"`
	Mime       string  `json:"mime"`
	Error      string  `json:"error"`
	CreatedAt  int64   `json:"created_at"`
	UpdatedAt  int64   `json:"updated_at"`
	Revision   int64   `json:"revision"`
}

// ChatStateResponse is GET /chats/{id}/state.
type ChatStateResponse struct {
	Chat          Chat                `json:"chat"`
	Settings      ChatSettings        `json:"settings"`
	Rows          []ChatRow           `json:"rows"`
	HasMoreRows   bool                `json:"has_more_rows"`
	Images        []ChatImageResponse `json:"images"`
	HasMoreImages bool                `json:"has_more_images"`
	Actions       []ActionResponse    `json:"actions"`
	Jobs          []JobResponse       `json:"jobs"`
}

// ChatRowsResponse is GET /chats/{id}/rows.
type ChatRowsResponse struct {
	Rows    []ChatRow `json:"rows"`
	HasMore bool      `json:"has_more"`
}

// ChatRowResponse is PUT /chats/{id}/rows/{rowID}, PUT /chats/{id}/rows/{rowID}/hidden, and POST /chats/{id}/rows/{rowID}/move.
type ChatRowResponse struct {
	Row ChatRow `json:"row"`
}

// ChatSearchResponse is GET /chats/{id}/search and GET /search.
type ChatSearchResponse struct {
	Hits       []ChatSearchHit `json:"hits"`
	NextCursor string          `json:"next_cursor,omitempty"`
}

// ChatSettingsResponse is GET and PATCH /chats/{id}/settings.
type ChatSettingsResponse struct {
	Settings ChatSettings `json:"settings"`
}

// ChatLorebookResponse is GET /chats/{id}/lorebook.
type ChatLorebookResponse struct {
	Entries []ChatLorebookEntry `json:"entries"`
	// Size is what the lorebook holds.
	Size *lore.BookSize `json:"size,omitempty"`
}

// ChatLorebookEntryResponse is POST/PUT chat lorebook entry routes.
type ChatLorebookEntryResponse struct {
	Entry ChatLorebookEntry `json:"entry"`
	// Size is the book's after the save.
	Size *lore.BookSize `json:"size,omitempty"`
}

// StarredListResponse is GET /chats/{id}/starred and POST /chats/{id}/starred/reorder.
type StarredListResponse struct {
	Notes []StarredEntry `json:"notes"`
}

// StarredResponse is POST/PATCH /chats/{id}/starred routes.
type StarredResponse struct {
	Note StarredEntry `json:"note"`
}

func chatDTO(c chat.Chat) Chat {
	return Chat{
		ID:         c.ID,
		Name:       c.Name,
		CreatedAt:  c.CreatedAt,
		UpdatedAt:  c.UpdatedAt,
		Revision:   c.Revision,
		ActiveAt:   c.ActiveAt,
		Preview:    c.Preview,
		Unreadable: c.Unreadable,
	}
}

func chatListDTO(list []chat.Chat) []Chat {
	out := make([]Chat, 0, len(list))
	for _, c := range list {
		out = append(out, chatDTO(c))
	}
	return out
}

func chatRowDTO(r chat.Row) ChatRow {
	return ChatRow{
		ID:           r.ID,
		Position:     r.Position,
		Parent:       r.Parent,
		Role:         r.Role,
		Author:       r.Author,
		MemberID:     r.MemberID,
		Text:         r.Text,
		Origin:       r.Origin,
		Meta:         ChatRowMeta(r.Meta),
		TurnOrdinal:  r.TurnOrdinal,
		Variants:     append([]string{}, r.Variants...),
		VariantIndex: r.VariantIndex,
		CreatedAt:    r.CreatedAt,
		UpdatedAt:    r.UpdatedAt,
		Revision:     r.Revision,
	}
}

func chatRowsDTO(rows []chat.Row) []ChatRow {
	out := make([]ChatRow, 0, len(rows))
	for _, r := range rows {
		out = append(out, chatRowDTO(r))
	}
	return out
}

func chatSettingsDTO(s chat.Settings) ChatSettings {
	values := s.Values
	if values == nil {
		values = map[string]any{}
	}
	return ChatSettings{Values: values, Revision: s.Revision, UpdatedAt: s.UpdatedAt}
}

func chatSearchHitsDTO(hits []chat.SearchHit) []ChatSearchHit {
	out := make([]ChatSearchHit, 0, len(hits))
	for _, h := range hits {
		hit := ChatSearchHit{ChatID: h.ChatID, Row: chatRowDTO(h.Row)}
		for _, part := range h.Snippet {
			hit.Snippet = append(hit.Snippet, ChatSearchSnippetPart(part))
		}
		out = append(out, hit)
	}
	return out
}

func chatLorebookEntryDTO(e chat.ChatLorebookEntry) ChatLorebookEntry {
	spec := e.Spec
	if spec != nil {
		spec = append(json.RawMessage(nil), spec...)
	}
	return ChatLorebookEntry{
		ID:          e.ID,
		Key:         e.Key,
		Position:    e.Position,
		Spec:        spec,
		CharacterID: e.CharacterID,
		CreatedAt:   e.CreatedAt,
		UpdatedAt:   e.UpdatedAt,
		Revision:    e.Revision,
	}
}

func chatLorebookEntriesDTO(entries []chat.ChatLorebookEntry) []ChatLorebookEntry {
	out := make([]ChatLorebookEntry, 0, len(entries))
	for _, e := range entries {
		out = append(out, chatLorebookEntryDTO(e))
	}
	return out
}

func starredNoteDTO(n chat.StarredEntry) StarredEntry {
	return StarredEntry{
		ID:         n.ID,
		EntryID:    n.EntryID,
		LorebookID: n.LorebookID,
		BookScope:  n.BookScope,
		Position:   n.Position,
		Enabled:    n.Enabled,
		Comment:    n.Comment,
		Title:      n.Title,
		Text:       n.Text,
		Missing:    n.Missing,
		CreatedAt:  n.CreatedAt,
		UpdatedAt:  n.UpdatedAt,
		Revision:   n.Revision,
	}
}

func starredNotesDTO(notes []chat.StarredEntry) []StarredEntry {
	out := make([]StarredEntry, 0, len(notes))
	for _, n := range notes {
		out = append(out, starredNoteDTO(n))
	}
	return out
}
