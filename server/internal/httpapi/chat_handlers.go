package httpapi

import (
	"errors"
	"strconv"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/generation"
)

func chatManagerOf(c *Call) (*chat.Manager, error) {
	if c.Space == nil || c.Space.Chat == nil {
		return nil, apperr.Internal(errors.New("httpapi: chat manager is not available"))
	}
	return c.Space.Chat, nil
}

func chatParam(c *Call, name, label string) (string, error) {
	v := c.Params[name]
	if strings.TrimSpace(v) == "" {
		return "", apperr.Validation("invalid "+label, name+" is required")
	}
	return v, nil
}

func chatQueryLimit(c *Call) (int, error) {
	raw := strings.TrimSpace(c.Request.URL.Query().Get("limit"))
	if raw == "" {
		return 0, nil
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 0 {
		return 0, apperr.Validation("invalid limit", "limit must be a non-negative integer")
	}
	return n, nil
}

func chatQueryBeforePosition(c *Call) (*int64, error) {
	raw := strings.TrimSpace(c.Request.URL.Query().Get("before_position"))
	if raw == "" {
		return nil, nil
	}
	n, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || n < 0 {
		return nil, apperr.Validation("invalid before_position", "before_position must be a non-negative integer")
	}
	return &n, nil
}

func (h *handlers) listChats(c *Call, _ NoRequest) (ChatListResponse, error) {
	m, err := chatManagerOf(c)
	if err != nil {
		return ChatListResponse{}, err
	}
	chats, err := m.List(c.Context)
	if err != nil {
		return ChatListResponse{}, err
	}
	return ChatListResponse{Chats: chatListDTO(chats)}, nil
}

func (h *handlers) createChat(c *Call, req ChatCreateRequest) (ChatResponse, error) {
	m, err := chatManagerOf(c)
	if err != nil {
		return ChatResponse{}, err
	}
	created, err := m.Create(c.Context, chat.CreateInput{
		Name:           req.Name,
		UniverseID:     req.UniverseID,
		Scenario:       req.Scenario,
		ConnectionID:   req.ConnectionID,
		PromptbookRefs: req.PromptbookRefs,
		LorebookRefs:   req.LorebookRefs,
		GreetingIndex:  req.GreetingIndex,
	})
	if err != nil {
		return ChatResponse{}, err
	}
	return ChatResponse{Chat: chatDTO(created)}, nil
}

func (h *handlers) getChat(c *Call, _ NoRequest) (ChatResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return ChatResponse{}, err
	}
	m, err := chatManagerOf(c)
	if err != nil {
		return ChatResponse{}, err
	}
	found, err := m.Get(c.Context, chatID)
	if err != nil {
		return ChatResponse{}, err
	}
	return ChatResponse{Chat: chatDTO(found)}, nil
}

func (h *handlers) updateChat(c *Call, req ChatUpdateRequest) (ChatResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return ChatResponse{}, err
	}
	m, err := chatManagerOf(c)
	if err != nil {
		return ChatResponse{}, err
	}
	updated, err := m.Update(c.Context, chatID, req.ExpectedRevision, req.Name)
	if err != nil {
		return ChatResponse{}, err
	}
	return ChatResponse{Chat: chatDTO(updated)}, nil
}

func (h *handlers) deleteChat(c *Call, req ChatDeleteRequest) (Empty, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return Empty{}, err
	}
	m, err := chatManagerOf(c)
	if err != nil {
		return Empty{}, err
	}
	if err := m.Delete(c.Context, chatID, req.ExpectedRevision); err != nil {
		return Empty{}, err
	}
	return Empty{}, nil
}

func (h *handlers) chatState(c *Call, _ NoRequest) (ChatStateResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return ChatStateResponse{}, err
	}
	m, err := chatManagerOf(c)
	if err != nil {
		return ChatStateResponse{}, err
	}
	limit, err := chatQueryLimit(c)
	if err != nil {
		return ChatStateResponse{}, err
	}
	history, herr := c.Space.HistorySettings(c.Context, chatID)
	if herr != nil {
		return ChatStateResponse{}, herr
	}
	if strings.TrimSpace(c.Request.URL.Query().Get("limit")) == "" {
		limit = history.MainTurns
	}
	if limit < 1 {
		limit = 1
	}
	if limit > 200 {
		limit = 200
	}
	state, err := m.State(c.Context, chatID, limit)
	if err != nil {
		return ChatStateResponse{}, err
	}
	images := make([]ChatImageResponse, 0)
	if c.Space.Images != nil {
		imgLimit := history.MainImages
		if imgLimit < 1 {
			imgLimit = 1
		}
		if imgLimit > 200 {
			imgLimit = 200
		}
		list, ierr := c.Space.Images.Newest(c.Context, chatID, imgLimit)
		if ierr != nil {
			return ChatStateResponse{}, ierr
		}
		images = chatImagesFrom(list)
	}
	actions := make([]ActionResponse, 0)
	jobs := make([]JobResponse, 0)
	if c.Space.Generation != nil {
		owner := generation.Owner{Kind: generation.OwnerChat, ID: chatID}
		active, aerr := c.Space.Generation.ListActiveActions(c.Context, owner)
		if aerr != nil {
			return ChatStateResponse{}, aerr
		}
		actions = actionDTOs(active)
		jobs = jobDTOs(c.Space.Generation.ActiveJobsForOwner(owner))
	}
	return ChatStateResponse{
		Chat:        chatDTO(state.Chat),
		Settings:    chatSettingsDTO(state.Settings),
		Rows:        chatRowsDTO(state.Rows),
		HasMoreRows: state.HasMoreRows,
		Images:      images,
		Actions:     actions,
		Jobs:        jobs,
		Stages:      chatStagesDTO(m.Stages(chatID)),
	}, nil
}

func (h *handlers) selectChatStage(c *Call, req ChatStageIndexRequest) (ChatStageResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return ChatStageResponse{}, err
	}
	stage, err := chatParam(c, "stage", "stage")
	if err != nil {
		return ChatStageResponse{}, err
	}
	m, err := chatManagerOf(c)
	if err != nil {
		return ChatStageResponse{}, err
	}
	st, err := m.SelectCandidate(c.Context, chatID, stage, req.Index)
	if err != nil {
		return ChatStageResponse{}, err
	}
	return stageResponseAfterFlush(c, m, chatID, st)
}

func (h *handlers) removeChatStageCandidate(c *Call, req ChatStageIndexRequest) (ChatStageResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return ChatStageResponse{}, err
	}
	stage, err := chatParam(c, "stage", "stage")
	if err != nil {
		return ChatStageResponse{}, err
	}
	m, err := chatManagerOf(c)
	if err != nil {
		return ChatStageResponse{}, err
	}
	st, err := m.RemoveCandidate(c.Context, chatID, stage, req.Index)
	if err != nil {
		return ChatStageResponse{}, err
	}
	return stageResponseAfterFlush(c, m, chatID, st)
}

// stageResponseAfterFlush persists a row-bound candidate selection through
// the shared selection writer before answering, so HTTP callers see the
// canonical row revision that matches the selected candidate.
func stageResponseAfterFlush(c *Call, m *chat.Manager, chatID string, st chat.Stage) (ChatStageResponse, error) {
	if strings.TrimSpace(st.RowID) == "" {
		return ChatStageResponse{Stage: chatStageDTO(st)}, nil
	}
	if err := m.FlushSelections(c.Context, chatID); err != nil {
		return ChatStageResponse{}, err
	}
	if refreshed, ok := m.StageState(chatID, st.Stage); ok {
		st = refreshed
	}
	row, err := m.GetRow(c.Context, chatID, st.RowID)
	if err != nil {
		return ChatStageResponse{}, err
	}
	rowDTO := chatRowDTO(row)
	return ChatStageResponse{Stage: chatStageDTO(st), Row: &rowDTO}, nil
}

func (h *handlers) flushChatStages(c *Call, _ Empty) (ChatStagesResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return ChatStagesResponse{}, err
	}
	m, err := chatManagerOf(c)
	if err != nil {
		return ChatStagesResponse{}, err
	}
	if err := m.FlushSelections(c.Context, chatID); err != nil {
		return ChatStagesResponse{}, err
	}
	return ChatStagesResponse{Stages: chatStagesDTO(m.Stages(chatID))}, nil
}

func (h *handlers) chatRows(c *Call, _ NoRequest) (ChatRowsResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return ChatRowsResponse{}, err
	}
	beforePosition, err := chatQueryBeforePosition(c)
	if err != nil {
		return ChatRowsResponse{}, err
	}
	limit, err := chatQueryLimit(c)
	if err != nil {
		return ChatRowsResponse{}, err
	}
	if strings.TrimSpace(c.Request.URL.Query().Get("limit")) == "" {
		history, herr := c.Space.HistorySettings(c.Context, chatID)
		if herr != nil {
			return ChatRowsResponse{}, herr
		}
		limit = history.OlderTurns
	}
	if limit < 1 {
		limit = 1
	}
	if limit > 200 {
		limit = 200
	}
	m, err := chatManagerOf(c)
	if err != nil {
		return ChatRowsResponse{}, err
	}
	page, err := m.RowsPage(c.Context, chatID, beforePosition, limit)
	if err != nil {
		return ChatRowsResponse{}, err
	}
	return ChatRowsResponse{Rows: chatRowsDTO(page.Rows), HasMore: page.HasMore}, nil
}

func (h *handlers) editChatRow(c *Call, req ChatRowEditRequest) (ChatRowResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return ChatRowResponse{}, err
	}
	rowID, err := chatParam(c, "rowID", "row id")
	if err != nil {
		return ChatRowResponse{}, err
	}
	m, err := chatManagerOf(c)
	if err != nil {
		return ChatRowResponse{}, err
	}
	row, err := m.EditRow(c.Context, chatID, rowID, req.ExpectedRevision, req.Text)
	if err != nil {
		return ChatRowResponse{}, err
	}
	return ChatRowResponse{Row: chatRowDTO(row)}, nil
}

func (h *handlers) deleteChatRow(c *Call, req ChatRowDeleteRequest) (Empty, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return Empty{}, err
	}
	rowID, err := chatParam(c, "rowID", "row id")
	if err != nil {
		return Empty{}, err
	}
	m, err := chatManagerOf(c)
	if err != nil {
		return Empty{}, err
	}
	if err := m.DeleteRow(c.Context, chatID, rowID, req.ExpectedRevision); err != nil {
		return Empty{}, err
	}
	return Empty{}, nil
}

func (h *handlers) deleteChatRowRange(c *Call, req ChatRowDeleteRangeRequest) (Empty, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return Empty{}, err
	}
	m, err := chatManagerOf(c)
	if err != nil {
		return Empty{}, err
	}
	if err := m.DeleteRange(c.Context, chatID, req.StartRowID, req.EndRowID); err != nil {
		return Empty{}, err
	}
	return Empty{}, nil
}

func (h *handlers) moveChatRow(c *Call, req ChatRowMoveRequest) (ChatRowResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return ChatRowResponse{}, err
	}
	rowID, err := chatParam(c, "rowID", "row id")
	if err != nil {
		return ChatRowResponse{}, err
	}
	m, err := chatManagerOf(c)
	if err != nil {
		return ChatRowResponse{}, err
	}
	row, err := m.MoveRow(c.Context, chatID, rowID, req.BeforeRowID, req.AfterRowID)
	if err != nil {
		return ChatRowResponse{}, err
	}
	return ChatRowResponse{Row: chatRowDTO(row)}, nil
}

func (h *handlers) branchChat(c *Call, req ChatBranchRequest) (ChatResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return ChatResponse{}, err
	}
	m, err := chatManagerOf(c)
	if err != nil {
		return ChatResponse{}, err
	}
	branched, err := m.Branch(c.Context, chatID, req.ThroughRowID, req.Name)
	if err != nil {
		return ChatResponse{}, err
	}
	return ChatResponse{Chat: chatDTO(branched)}, nil
}

func (h *handlers) searchChat(c *Call, _ NoRequest) (ChatSearchResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return ChatSearchResponse{}, err
	}
	limit, err := chatQueryLimit(c)
	if err != nil {
		return ChatSearchResponse{}, err
	}
	m, err := chatManagerOf(c)
	if err != nil {
		return ChatSearchResponse{}, err
	}
	hits, err := m.SearchChat(c.Context, chatID, c.Request.URL.Query().Get("q"), limit)
	if err != nil {
		return ChatSearchResponse{}, err
	}
	return ChatSearchResponse{Hits: chatSearchHitsDTO(hits)}, nil
}

func (h *handlers) searchProfile(c *Call, _ NoRequest) (ChatSearchResponse, error) {
	limit, err := chatQueryLimit(c)
	if err != nil {
		return ChatSearchResponse{}, err
	}
	m, err := chatManagerOf(c)
	if err != nil {
		return ChatSearchResponse{}, err
	}
	hits, err := m.SearchProfile(c.Context, c.Request.URL.Query().Get("q"), limit)
	if err != nil {
		return ChatSearchResponse{}, err
	}
	return ChatSearchResponse{Hits: chatSearchHitsDTO(hits)}, nil
}

func (h *handlers) getChatSettings(c *Call, _ NoRequest) (ChatSettingsResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return ChatSettingsResponse{}, err
	}
	m, err := chatManagerOf(c)
	if err != nil {
		return ChatSettingsResponse{}, err
	}
	settings, err := m.GetSettings(c.Context, chatID)
	if err != nil {
		return ChatSettingsResponse{}, err
	}
	return ChatSettingsResponse{Settings: chatSettingsDTO(settings)}, nil
}

func (h *handlers) patchChatSettings(c *Call, req ChatSettingsPatchRequest) (ChatSettingsResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return ChatSettingsResponse{}, err
	}
	m, err := chatManagerOf(c)
	if err != nil {
		return ChatSettingsResponse{}, err
	}
	settings, err := m.PatchSettings(c.Context, chatID, req.ExpectedRevision, req.Patch, req.Clear)
	if err != nil {
		return ChatSettingsResponse{}, err
	}
	return ChatSettingsResponse{Settings: chatSettingsDTO(settings)}, nil
}

func (h *handlers) listChatLorebooks(c *Call, _ NoRequest) (ChatLorebooksResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return ChatLorebooksResponse{}, err
	}
	m, err := chatManagerOf(c)
	if err != nil {
		return ChatLorebooksResponse{}, err
	}
	books, err := m.ListLorebooks(c.Context, chatID)
	if err != nil {
		return ChatLorebooksResponse{}, err
	}
	return ChatLorebooksResponse{Books: chatLorebooksDTO(books)}, nil
}

func (h *handlers) createChatLorebook(c *Call, req ChatLorebookCreateRequest) (ChatLorebookResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return ChatLorebookResponse{}, err
	}
	m, err := chatManagerOf(c)
	if err != nil {
		return ChatLorebookResponse{}, err
	}
	book, err := m.CreateLorebook(c.Context, chatID, req.Name)
	if err != nil {
		return ChatLorebookResponse{}, err
	}
	return ChatLorebookResponse{Book: chatLorebookDTO(book)}, nil
}

func (h *handlers) getChatLorebook(c *Call, _ NoRequest) (ChatLorebookResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return ChatLorebookResponse{}, err
	}
	bookID, err := chatParam(c, "bookID", "lorebook id")
	if err != nil {
		return ChatLorebookResponse{}, err
	}
	m, err := chatManagerOf(c)
	if err != nil {
		return ChatLorebookResponse{}, err
	}
	book, entries, err := m.GetLorebook(c.Context, chatID, bookID)
	if err != nil {
		return ChatLorebookResponse{}, err
	}
	return ChatLorebookResponse{Book: chatLorebookDTO(book), Entries: chatLorebookEntriesDTO(entries)}, nil
}

func (h *handlers) updateChatLorebook(c *Call, req ChatLorebookUpdateRequest) (ChatLorebookResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return ChatLorebookResponse{}, err
	}
	bookID, err := chatParam(c, "bookID", "lorebook id")
	if err != nil {
		return ChatLorebookResponse{}, err
	}
	m, err := chatManagerOf(c)
	if err != nil {
		return ChatLorebookResponse{}, err
	}
	book, err := m.UpdateLorebook(c.Context, chatID, bookID, req.ExpectedRevision, req.Name)
	if err != nil {
		return ChatLorebookResponse{}, err
	}
	return ChatLorebookResponse{Book: chatLorebookDTO(book)}, nil
}

func (h *handlers) deleteChatLorebook(c *Call, req ChatLorebookDeleteRequest) (Empty, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return Empty{}, err
	}
	bookID, err := chatParam(c, "bookID", "lorebook id")
	if err != nil {
		return Empty{}, err
	}
	m, err := chatManagerOf(c)
	if err != nil {
		return Empty{}, err
	}
	if err := m.DeleteLorebook(c.Context, chatID, bookID, req.ExpectedRevision); err != nil {
		return Empty{}, err
	}
	return Empty{}, nil
}

func (h *handlers) createChatLorebookEntry(c *Call, req ChatLorebookEntryCreateRequest) (ChatLorebookEntryResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return ChatLorebookEntryResponse{}, err
	}
	bookID, err := chatParam(c, "bookID", "lorebook id")
	if err != nil {
		return ChatLorebookEntryResponse{}, err
	}
	m, err := chatManagerOf(c)
	if err != nil {
		return ChatLorebookEntryResponse{}, err
	}
	entry, err := m.CreateLorebookEntry(c.Context, chatID, bookID, chat.LorebookEntryInput{
		Key:      req.Key,
		Position: req.Position,
		Spec:     req.Spec,
	})
	if err != nil {
		return ChatLorebookEntryResponse{}, err
	}
	return ChatLorebookEntryResponse{Entry: chatLorebookEntryDTO(entry)}, nil
}

func (h *handlers) updateChatLorebookEntry(c *Call, req ChatLorebookEntryUpdateRequest) (ChatLorebookEntryResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return ChatLorebookEntryResponse{}, err
	}
	bookID, err := chatParam(c, "bookID", "lorebook id")
	if err != nil {
		return ChatLorebookEntryResponse{}, err
	}
	entryID, err := chatParam(c, "entryID", "lorebook entry id")
	if err != nil {
		return ChatLorebookEntryResponse{}, err
	}
	m, err := chatManagerOf(c)
	if err != nil {
		return ChatLorebookEntryResponse{}, err
	}
	entry, err := m.UpdateLorebookEntry(c.Context, chatID, bookID, entryID, req.ExpectedRevision,
		chat.LorebookEntryInput{Key: req.Key, Position: req.Position, Spec: req.Spec})
	if err != nil {
		return ChatLorebookEntryResponse{}, err
	}
	return ChatLorebookEntryResponse{Entry: chatLorebookEntryDTO(entry)}, nil
}

func (h *handlers) deleteChatLorebookEntry(c *Call, req ChatLorebookEntryDeleteRequest) (Empty, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return Empty{}, err
	}
	bookID, err := chatParam(c, "bookID", "lorebook id")
	if err != nil {
		return Empty{}, err
	}
	entryID, err := chatParam(c, "entryID", "lorebook entry id")
	if err != nil {
		return Empty{}, err
	}
	m, err := chatManagerOf(c)
	if err != nil {
		return Empty{}, err
	}
	if err := m.DeleteLorebookEntry(c.Context, chatID, bookID, entryID, req.ExpectedRevision); err != nil {
		return Empty{}, err
	}
	return Empty{}, nil
}

func (h *handlers) listStarred(c *Call, _ NoRequest) (StarredListResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return StarredListResponse{}, err
	}
	m, err := chatManagerOf(c)
	if err != nil {
		return StarredListResponse{}, err
	}
	notes, err := m.ListStarred(c.Context, chatID)
	if err != nil {
		return StarredListResponse{}, err
	}
	return StarredListResponse{Notes: starredNotesDTO(notes)}, nil
}

func (h *handlers) createStarred(c *Call, req StarredCreateRequest) (StarredResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return StarredResponse{}, err
	}
	m, err := chatManagerOf(c)
	if err != nil {
		return StarredResponse{}, err
	}
	note, err := m.CreateStarred(c.Context, chatID, chat.StarredCreateInput{
		EntryID:    req.EntryID,
		LorebookID: req.LorebookID,
		BookScope:  req.BookScope,
		Title:      req.Title,
		Text:       req.Text,
		Comment:    req.Comment,
		Position:   req.Position,
		Enabled:    req.Enabled,
	})
	if err != nil {
		return StarredResponse{}, err
	}
	return StarredResponse{Note: starredNoteDTO(note)}, nil
}

func (h *handlers) patchStarred(c *Call, req StarredPatchRequest) (StarredResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return StarredResponse{}, err
	}
	noteID, err := chatParam(c, "noteID", "starred note id")
	if err != nil {
		return StarredResponse{}, err
	}
	m, err := chatManagerOf(c)
	if err != nil {
		return StarredResponse{}, err
	}
	note, err := m.PatchStarred(c.Context, chatID, noteID, req.ExpectedRevision, chat.StarredPatch{
		Title:    req.Title,
		Text:     req.Text,
		Comment:  req.Comment,
		Position: req.Position,
		Enabled:  req.Enabled,
		Promote:  req.Promote,
	})
	if err != nil {
		return StarredResponse{}, err
	}
	return StarredResponse{Note: starredNoteDTO(note)}, nil
}

func (h *handlers) deleteStarred(c *Call, req StarredDeleteRequest) (Empty, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return Empty{}, err
	}
	noteID, err := chatParam(c, "noteID", "starred note id")
	if err != nil {
		return Empty{}, err
	}
	m, err := chatManagerOf(c)
	if err != nil {
		return Empty{}, err
	}
	if err := m.DeleteStarred(c.Context, chatID, noteID, req.ExpectedRevision); err != nil {
		return Empty{}, err
	}
	return Empty{}, nil
}

func (h *handlers) reorderStarred(c *Call, req StarredReorderRequest) (StarredListResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return StarredListResponse{}, err
	}
	m, err := chatManagerOf(c)
	if err != nil {
		return StarredListResponse{}, err
	}
	notes, err := m.ReorderStarred(c.Context, chatID, req.IDs)
	if err != nil {
		return StarredListResponse{}, err
	}
	return StarredListResponse{Notes: starredNotesDTO(notes)}, nil
}
