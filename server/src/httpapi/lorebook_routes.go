package httpapi

import (
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/lorebookmgr"
	"chronicles-decree/server/src/lorebooks"
	"chronicles-decree/server/src/scroll"
)

// entryResource is one entry plus its book identity.
type entryResource struct {
	ID   int64            `json:"id,omitempty"`
	Name string           `json:"name"`
	Type lorebookmgr.Type `json:"type"`
	Book string           `json:"book"`
	lorebooks.Spec
}

func entryFrom(entry lorebooks.Entry, target lorebookmgr.Target) entryResource {
	return entryResource{
		ID: entry.ID, Name: entry.Name, Type: target.Type, Book: target.ID,
		Spec: entry.Spec(),
	}
}

func parseBookQuery(r *http.Request) (lorebookmgr.BookQuery, error) {
	q := lorebookmgr.BookQuery{}
	typ, err := lorebookmgr.ParseType(r.URL.Query().Get("type"))
	if err != nil {
		return q, err
	}
	ret, err := lorebookmgr.ParseReturn(r.URL.Query().Get("return"))
	if err != nil {
		return q, err
	}
	q.Type = typ
	q.Return = ret
	q.ID = strings.TrimSpace(r.URL.Query().Get("id"))
	q.Query = strings.TrimSpace(r.URL.Query().Get("q"))
	if raw := strings.TrimSpace(r.URL.Query().Get("chat")); raw != "" {
		chatID, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || chatID <= 0 {
			return q, fmt.Errorf("%w: chat must be a positive id", apperr.ErrValidation)
		}
		q.ChatID = chatID
	}
	return q, nil
}

func parseTarget(r *http.Request) (lorebookmgr.Target, error) {
	typ, err := lorebookmgr.ParseType(r.URL.Query().Get("type"))
	if err != nil {
		return lorebookmgr.Target{}, err
	}
	if typ == "" {
		return lorebookmgr.Target{}, fmt.Errorf("%w: type is required", apperr.ErrValidation)
	}
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	if id == "" {
		return lorebookmgr.Target{}, fmt.Errorf("%w: id is required", apperr.ErrValidation)
	}
	return lorebookmgr.Target{Type: typ, ID: id}, nil
}

func entryName(r *http.Request) (string, error) {
	name := strings.TrimSpace(r.URL.Query().Get("entry"))
	if name == "" {
		return "", fmt.Errorf("%w: entry is required", apperr.ErrValidation)
	}
	return name, nil
}

func (h *handlers) listLorebooks(w http.ResponseWriter, r *http.Request) {
	q, err := parseBookQuery(r)
	if err != nil {
		writeError(w, err)
		return
	}
	books, err := h.deps.Lorebooks.Books(r.Context(), q)
	if err != nil {
		writeError(w, err)
		return
	}
	if books == nil {
		books = []lorebookmgr.Book{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"books": books})
}

func (h *handlers) getLorebook(w http.ResponseWriter, r *http.Request) {
	target, err := parseTarget(r)
	if err != nil {
		writeError(w, err)
		return
	}
	book, err := h.deps.Lorebooks.Book(r.Context(), target)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, book)
}

type bookBody struct {
	Entries map[string]lorebooks.Spec `json:"entries"`
}

func (h *handlers) createLorebook(w http.ResponseWriter, r *http.Request) {
	target, err := parseTarget(r)
	if err != nil {
		writeError(w, err)
		return
	}
	var req bookBody
	if !decodeBody(w, r, &req) {
		return
	}
	book, err := h.deps.Lorebooks.CreateBook(r.Context(), target, req.Entries)
	if err != nil {
		writeError(w, err)
		return
	}
	h.deps.Chats.InvalidateAll()
	writeJSON(w, http.StatusCreated, book)
}

func (h *handlers) putLorebook(w http.ResponseWriter, r *http.Request) {
	target, err := parseTarget(r)
	if err != nil {
		writeError(w, err)
		return
	}
	var req bookBody
	if !decodeBody(w, r, &req) {
		return
	}
	book, err := h.deps.Lorebooks.PutBook(r.Context(), target, req.Entries)
	if err != nil {
		writeError(w, err)
		return
	}
	h.deps.Chats.InvalidateAll()
	writeJSON(w, http.StatusOK, book)
}

func (h *handlers) deleteLorebook(w http.ResponseWriter, r *http.Request) {
	target, err := parseTarget(r)
	if err != nil {
		writeError(w, err)
		return
	}
	if err := h.deps.Lorebooks.DeleteBook(r.Context(), target); err != nil {
		writeError(w, err)
		return
	}
	h.deps.Chats.InvalidateAll()
	w.WriteHeader(http.StatusNoContent)
}

func (h *handlers) getLorebookEntry(w http.ResponseWriter, r *http.Request) {
	target, err := parseTarget(r)
	if err != nil {
		writeError(w, err)
		return
	}
	name, err := entryName(r)
	if err != nil {
		writeError(w, err)
		return
	}
	entry, ok, err := h.deps.Lorebooks.GetEntry(r.Context(), target, name)
	if err != nil {
		writeError(w, err)
		return
	}
	if !ok {
		writeJSON(w, http.StatusNotFound, errorBody{Error: "not found"})
		return
	}
	writeJSON(w, http.StatusOK, entryFrom(entry, target))
}

func (h *handlers) createLorebookEntry(w http.ResponseWriter, r *http.Request) {
	target, err := parseTarget(r)
	if err != nil {
		writeError(w, err)
		return
	}
	name, err := entryName(r)
	if err != nil {
		writeError(w, err)
		return
	}
	var spec lorebooks.Spec
	if !decodeBody(w, r, &spec) {
		return
	}
	entry, err := h.deps.Lorebooks.CreateEntry(r.Context(), target, name, spec)
	if err != nil {
		writeError(w, err)
		return
	}
	h.notifyEntry(target, entry, scroll.LorebookAdded)
	writeJSON(w, http.StatusCreated, entryFrom(entry, target))
}

func (h *handlers) updateLorebookEntry(w http.ResponseWriter, r *http.Request) {
	target, err := parseTarget(r)
	if err != nil {
		writeError(w, err)
		return
	}
	name, err := entryName(r)
	if err != nil {
		writeError(w, err)
		return
	}
	var spec lorebooks.Spec
	if !decodeBody(w, r, &spec) {
		return
	}
	entry, err := h.deps.Lorebooks.UpdateEntry(r.Context(), target, name, spec)
	if err != nil {
		writeError(w, err)
		return
	}
	h.notifyEntry(target, entry, scroll.LorebookUpdated)
	writeJSON(w, http.StatusOK, entryFrom(entry, target))
}

func (h *handlers) deleteLorebookEntry(w http.ResponseWriter, r *http.Request) {
	target, err := parseTarget(r)
	if err != nil {
		writeError(w, err)
		return
	}
	name, err := entryName(r)
	if err != nil {
		writeError(w, err)
		return
	}
	entry, ok, err := h.deps.Lorebooks.GetEntry(r.Context(), target, name)
	if err != nil {
		writeError(w, err)
		return
	}
	if !ok {
		writeJSON(w, http.StatusNotFound, errorBody{Error: "not found"})
		return
	}
	if err := h.deps.Lorebooks.DeleteEntry(r.Context(), target, entry.Name); err != nil {
		writeError(w, err)
		return
	}
	h.notifyEntry(target, entry, scroll.LorebookDeleted)
	w.WriteHeader(http.StatusNoContent)
}

func (h *handlers) notifyEntry(target lorebookmgr.Target, entry lorebooks.Entry, action scroll.ChangeAction) {
	if target.Type != lorebookmgr.TypeChat {
		h.deps.Chats.InvalidateAll()
		return
	}
	chatID, err := strconv.ParseInt(target.ID, 10, 64)
	if err != nil {
		h.deps.Chats.InvalidateAll()
		return
	}
	h.deps.Chats.NotifyLorebook(chatID, entry.ID, action)
}
