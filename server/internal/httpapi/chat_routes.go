package httpapi

import "net/http"

// RegisterChatRoutes registers the W4 chat lifecycle, rows, settings,
// lorebook, starred, and search routes.
func RegisterChatRoutes(reg *Registry, deps Deps) {
	h := &handlers{deps: deps}

	// Chats.
	Register[NoRequest, ChatListResponse](reg, http.MethodGet, "/chats",
		"List chats ordered by updated_at descending", AccessSession, h.listChats)
	Register[ChatCreateRequest, ChatResponse](reg, http.MethodPost, "/chats",
		"Create a chat with creation-snapshot settings and greeting row", AccessSession, h.createChat)
	Register[NoRequest, ChatResponse](reg, http.MethodGet, "/chats/{id}",
		"Get one chat registry row", AccessSession, h.getChat)
	Register[ChatUpdateRequest, ChatResponse](reg, http.MethodPut, "/chats/{id}",
		"Rename a chat with revision CAS", AccessSession, h.updateChat)
	Register[ChatDeleteRequest, Empty](reg, http.MethodDelete, "/chats/{id}",
		"Delete a chat and its chat database files with revision CAS", AccessSession, h.deleteChat)
	Register[NoRequest, ChatStateResponse](reg, http.MethodGet, "/chats/{id}/state",
		"Get chat state: registry row, settings, newest rows, newest image page, active actions and jobs (?limit)", AccessSession, h.chatState)

	// Rows.
	Register[NoRequest, ChatRowsResponse](reg, http.MethodGet, "/chats/{id}/rows",
		"List one ascending page of chat rows (?before_position, ?limit)", AccessSession, h.chatRows)
	Register[ChatRowEditRequest, ChatRowResponse](reg, http.MethodPut, "/chats/{id}/rows/{rowID}",
		"Edit a row's text with revision CAS, clearing compression state", AccessSession, h.editChatRow)
	Register[ChatRowDeleteRequest, Empty](reg, http.MethodDelete, "/chats/{id}/rows/{rowID}",
		"Delete a row with revision CAS (boundary deletes its turn)", AccessSession, h.deleteChatRow)
	Register[ChatRowDeleteRangeRequest, Empty](reg, http.MethodPost, "/chats/{id}/rows/delete-range",
		"Delete an inclusive row range bounded to one turn", AccessSession, h.deleteChatRowRange)
	Register[ChatRowMoveRequest, ChatRowResponse](reg, http.MethodPost, "/chats/{id}/rows/{rowID}/move",
		"Move a row relative to a neighbor row", AccessSession, h.moveChatRow)
	Register[ChatBranchRequest, ChatResponse](reg, http.MethodPost, "/chats/{id}/branch",
		"Create a new chat branching rows through a row", AccessSession, h.branchChat)

	// Turn-overlay stages and candidates (R1 select, R6 remove, flush).
	Register[ChatStageIndexRequest, ChatStageResponse](reg, http.MethodPost, "/chats/{id}/stages/{stage}/select",
		"Select an existing stage candidate (R1, non-destructive; flushes the bound row)", AccessSession, h.selectChatStage)
	Register[ChatStageIndexRequest, ChatStageResponse](reg, http.MethodPost, "/chats/{id}/stages/{stage}/remove",
		"Remove one stage candidate (R6, non-destructive; flushes the bound row)", AccessSession, h.removeChatStageCandidate)
	Register[Empty, ChatStagesResponse](reg, http.MethodPost, "/chats/{id}/stages/flush",
		"Flush pending candidate selection changes and list turn stages", AccessSession, h.flushChatStages)

	// Search.
	Register[NoRequest, ChatSearchResponse](reg, http.MethodGet, "/chats/{id}/search",
		"Search committed rows in one chat (?q, ?limit)", AccessSession, h.searchChat)
	Register[NoRequest, ChatSearchResponse](reg, http.MethodGet, "/search",
		"Search committed rows across the profile's chats (?q, ?limit)", AccessSession, h.searchProfile)

	// Settings.
	Register[NoRequest, ChatSettingsResponse](reg, http.MethodGet, "/chats/{id}/settings",
		"Get sparse chat settings values and revision", AccessSession, h.getChatSettings)
	Register[ChatSettingsPatchRequest, ChatSettingsResponse](reg, http.MethodPatch, "/chats/{id}/settings",
		"Patch or clear sparse chat settings with revision CAS", AccessSession, h.patchChatSettings)

	// Chat lorebooks and entries.
	Register[NoRequest, ChatLorebooksResponse](reg, http.MethodGet, "/chats/{id}/lorebooks",
		"List chat lorebooks", AccessSession, h.listChatLorebooks)
	Register[ChatLorebookCreateRequest, ChatLorebookResponse](reg, http.MethodPost, "/chats/{id}/lorebooks",
		"Create a chat lorebook", AccessSession, h.createChatLorebook)
	Register[NoRequest, ChatLorebookResponse](reg, http.MethodGet, "/chats/{id}/lorebooks/{bookID}",
		"Get a chat lorebook with its entries", AccessSession, h.getChatLorebook)
	Register[ChatLorebookUpdateRequest, ChatLorebookResponse](reg, http.MethodPut, "/chats/{id}/lorebooks/{bookID}",
		"Rename a chat lorebook with revision CAS", AccessSession, h.updateChatLorebook)
	Register[ChatLorebookDeleteRequest, Empty](reg, http.MethodDelete, "/chats/{id}/lorebooks/{bookID}",
		"Delete a chat lorebook and its entries with revision CAS", AccessSession, h.deleteChatLorebook)
	Register[ChatLorebookEntryCreateRequest, ChatLorebookEntryResponse](reg, http.MethodPost,
		"/chats/{id}/lorebooks/{bookID}/entries",
		"Create a chat lorebook entry", AccessSession, h.createChatLorebookEntry)
	Register[ChatLorebookEntryUpdateRequest, ChatLorebookEntryResponse](reg, http.MethodPut,
		"/chats/{id}/lorebooks/{bookID}/entries/{entryID}",
		"Update a chat lorebook entry with revision CAS", AccessSession, h.updateChatLorebookEntry)
	Register[ChatLorebookEntryDeleteRequest, Empty](reg, http.MethodDelete,
		"/chats/{id}/lorebooks/{bookID}/entries/{entryID}",
		"Delete a chat lorebook entry with revision CAS", AccessSession, h.deleteChatLorebookEntry)

	// Starred notes.
	Register[NoRequest, StarredListResponse](reg, http.MethodGet, "/chats/{id}/starred",
		"List starred notes ordered by position", AccessSession, h.listStarred)
	Register[StarredCreateRequest, StarredResponse](reg, http.MethodPost, "/chats/{id}/starred",
		"Create a starred quick note or reference an existing entry", AccessSession, h.createStarred)
	Register[StarredPatchRequest, StarredResponse](reg, http.MethodPatch, "/chats/{id}/starred/{noteID}",
		"Patch a starred note with revision CAS", AccessSession, h.patchStarred)
	Register[StarredDeleteRequest, Empty](reg, http.MethodDelete, "/chats/{id}/starred/{noteID}",
		"Delete a starred note reference with revision CAS", AccessSession, h.deleteStarred)
	Register[StarredReorderRequest, StarredListResponse](reg, http.MethodPost, "/chats/{id}/starred/reorder",
		"Reorder starred notes (listed first, unlisted keep relative order)", AccessSession, h.reorderStarred)
}
