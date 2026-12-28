package httpapi

import "net/http"

// RegisterChatRoutes registers the chat lifecycle, rows, settings,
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
	Register[ChatRowHiddenRequest, ChatRowResponse](reg, http.MethodPut, "/chats/{id}/rows/{rowID}/hidden",
		"Hide a row from every prompt, or show it again, with revision CAS", AccessSession, h.hideChatRow)
	Register[ChatRowDeleteRequest, Empty](reg, http.MethodDelete, "/chats/{id}/rows/{rowID}",
		"Delete a row with revision CAS (boundary deletes its turn)", AccessSession, h.deleteChatRow)
	Register[ChatRowDeleteRangeRequest, Empty](reg, http.MethodPost, "/chats/{id}/rows/delete-range",
		"Delete an inclusive row range within one turn, or over any turns up to the last row", AccessSession, h.deleteChatRowRange)
	Register[ChatRowMoveRequest, ChatRowResponse](reg, http.MethodPost, "/chats/{id}/rows/{rowID}/move",
		"Move a row relative to a neighbor row", AccessSession, h.moveChatRow)
	Register[NoRequest, ChatRowCompressedResponse](reg, http.MethodGet, "/chats/{id}/rows/{rowID}/compressed",
		"The compressed text older history may send instead of a row", AccessSession, h.getChatRowCompressed)
	Register[ChatRowCompressedRequest, ChatRowCompressedResponse](reg, http.MethodPut, "/chats/{id}/rows/{rowID}/compressed",
		"Set the compressed text of a row; empty clears it", AccessSession, h.setChatRowCompressed)
	Register[ChatRowVariantRequest, ChatRowResponse](reg, http.MethodPost, "/chats/{id}/rows/{rowID}/variants/select",
		"Select one variant of a reply row with revision CAS", AccessSession, h.selectChatRowVariant)
	Register[ChatRowVariantRequest, ChatRowResponse](reg, http.MethodPost, "/chats/{id}/rows/{rowID}/variants/remove",
		"Remove one variant of a reply row with revision CAS", AccessSession, h.removeChatRowVariant)
	Register[ChatBranchRequest, ChatResponse](reg, http.MethodPost, "/chats/{id}/branch",
		"Create a new chat branching rows through a row", AccessSession, h.branchChat)

	// Search.
	Register[NoRequest, ChatSearchResponse](reg, http.MethodGet, "/chats/{id}/search",
		"Search one chat by relevance; empty q browses newest first (?q, ?limit, ?cursor)", AccessSession, h.searchChat)
	Register[NoRequest, ChatSearchResponse](reg, http.MethodGet, "/search",
		"Search the profile's chats; empty q browses newest first (?q, ?limit, ?cursor)", AccessSession, h.searchProfile)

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
	Register[ChatLorebookEntryDeleteRequest, LorebookEntryDeleteResponse](reg, http.MethodDelete,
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
