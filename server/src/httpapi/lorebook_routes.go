package httpapi

import (
	"context"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/compressor"
	"chronicles-decree/server/src/lorebookmgr"
	"chronicles-decree/server/src/lorebooks"
)

// Route split (readme canonical):
//
//	GET /lorebooks                      -> list books/entries (filters)
//	GET/POST/PUT/DELETE /lorebook       -> one whole book
//	GET/POST/PUT/DELETE /lorebook/entry -> one entry (?entry=<name>)
//
// Each route does exactly one job: an `entry` argument on /lorebooks or
// /lorebook is a 400 instead of silently switching modes.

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

// parseBookQuery reads the shared list filters: scope, lorebook, chat,
// return, q. scope may be empty to list every scope.
func parseBookQuery(r *http.Request) (lorebookmgr.BookQuery, error) {
	q := lorebookmgr.BookQuery{}
	scope, err := lorebookmgr.ParseType(r.URL.Query().Get("scope"))
	if err != nil {
		return q, err
	}
	ret, err := lorebookmgr.ParseReturn(r.URL.Query().Get("return"))
	if err != nil {
		return q, err
	}
	q.Type = scope
	q.Return = ret
	q.ID = strings.TrimSpace(r.URL.Query().Get("lorebook"))
	q.Query = strings.TrimSpace(r.URL.Query().Get("q"))
	if q.ID != "" && q.Type == "" {
		return q, fmt.Errorf("%w: scope is required when lorebook is provided", apperr.ErrValidation)
	}
	if raw := strings.TrimSpace(r.URL.Query().Get("chat")); raw != "" {
		chatID, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || chatID <= 0 {
			return q, fmt.Errorf("%w: chat must be a positive id", apperr.ErrValidation)
		}
		q.ChatID = chatID
	}
	return q, nil
}

// parseTarget resolves one concrete book. For chat scope the chat id is
// the book id; `lorebook` is accepted as a fallback for convenience.
func parseTarget(r *http.Request) (lorebookmgr.Target, error) {
	scope, err := lorebookmgr.ParseType(r.URL.Query().Get("scope"))
	if err != nil {
		return lorebookmgr.Target{}, err
	}
	if scope == "" {
		return lorebookmgr.Target{}, fmt.Errorf("%w: scope is required", apperr.ErrValidation)
	}
	id := strings.TrimSpace(r.URL.Query().Get("lorebook"))
	if scope == lorebookmgr.TypeChat {
		if chat := strings.TrimSpace(r.URL.Query().Get("chat")); chat != "" {
			id = chat
		}
	}
	if id == "" {
		if scope == lorebookmgr.TypeChat {
			return lorebookmgr.Target{}, fmt.Errorf("%w: chat or lorebook is required", apperr.ErrValidation)
		}
		return lorebookmgr.Target{}, fmt.Errorf("%w: lorebook is required", apperr.ErrValidation)
	}
	return lorebookmgr.Target{Type: scope, ID: id}, nil
}

// targetOrFail resolves the target and writes the error response.
func targetOrFail(w http.ResponseWriter, r *http.Request) (lorebookmgr.Target, bool) {
	target, err := parseTarget(r)
	if err != nil {
		writeError(w, err)
		return lorebookmgr.Target{}, false
	}
	return target, true
}

// entryName reads the required entry name.
func entryName(r *http.Request) (string, error) {
	name := strings.TrimSpace(r.URL.Query().Get("entry"))
	if name == "" {
		return "", fmt.Errorf("%w: entry is required", apperr.ErrValidation)
	}
	return name, nil
}

// rejectEntryParam fails when an entry argument is used on a book route.
func rejectEntryParam(w http.ResponseWriter, r *http.Request) bool {
	if strings.TrimSpace(r.URL.Query().Get("entry")) == "" {
		return false
	}
	writeError(w, fmt.Errorf("%w: use /lorebook/entry for single entries", apperr.ErrValidation))
	return true
}

// listLorebooks lists books (summaries, entry names, or complete specs).
func (h *handlers) listLorebooks(w http.ResponseWriter, r *http.Request) {
	if rejectEntryParam(w, r) {
		return
	}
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

// bookBody is the whole-book write payload.
type bookBody struct {
	Entries map[string]lorebooks.Spec `json:"entries"`
}

// getLorebook returns one whole book.
func (h *handlers) getLorebook(w http.ResponseWriter, r *http.Request) {
	if rejectEntryParam(w, r) {
		return
	}
	target, ok := targetOrFail(w, r)
	if !ok {
		return
	}
	book, err := h.deps.Lorebooks.Book(r.Context(), target)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, book)
}

// createLorebook creates one whole book.
func (h *handlers) createLorebook(w http.ResponseWriter, r *http.Request) {
	if rejectEntryParam(w, r) {
		return
	}
	target, ok := targetOrFail(w, r)
	if !ok {
		return
	}
	route(w, r, http.StatusCreated, func(ctx context.Context, req bookBody) (any, error) {
		return h.deps.Lorebooks.CreateBook(ctx, target, req.Entries)
	})
}

// putLorebook replaces one whole book.
func (h *handlers) putLorebook(w http.ResponseWriter, r *http.Request) {
	if rejectEntryParam(w, r) {
		return
	}
	target, ok := targetOrFail(w, r)
	if !ok {
		return
	}
	route(w, r, http.StatusOK, func(ctx context.Context, req bookBody) (any, error) {
		return h.deps.Lorebooks.PutBook(ctx, target, req.Entries)
	})
}

// deleteLorebook deletes one whole book.
func (h *handlers) deleteLorebook(w http.ResponseWriter, r *http.Request) {
	if rejectEntryParam(w, r) {
		return
	}
	target, ok := targetOrFail(w, r)
	if !ok {
		return
	}
	if err := h.deps.Lorebooks.DeleteBook(r.Context(), target); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// getLorebookEntry returns one entry.
func (h *handlers) getLorebookEntry(w http.ResponseWriter, r *http.Request) {
	target, ok := targetOrFail(w, r)
	if !ok {
		return
	}
	name, err := entryName(r)
	if err != nil {
		writeError(w, err)
		return
	}
	entry, found, err := h.deps.Lorebooks.GetEntry(r.Context(), target, name)
	if err != nil {
		writeError(w, err)
		return
	}
	if !found {
		writeJSON(w, http.StatusNotFound, errorBody{Error: "not found"})
		return
	}
	writeJSON(w, http.StatusOK, entryFrom(entry, target))
}

// createLorebookEntry creates one entry.
func (h *handlers) createLorebookEntry(w http.ResponseWriter, r *http.Request) {
	target, ok := targetOrFail(w, r)
	if !ok {
		return
	}
	name, err := entryName(r)
	if err != nil {
		writeError(w, err)
		return
	}
	route(w, r, http.StatusCreated, func(ctx context.Context, spec lorebooks.Spec) (any, error) {
		entry, err := h.deps.Lorebooks.CreateEntry(ctx, target, name, spec)
		if err != nil {
			return nil, err
		}
		return entryFrom(entry, target), nil
	})
}

// putLorebookEntry upserts one entry.
func (h *handlers) putLorebookEntry(w http.ResponseWriter, r *http.Request) {
	target, ok := targetOrFail(w, r)
	if !ok {
		return
	}
	name, err := entryName(r)
	if err != nil {
		writeError(w, err)
		return
	}
	route(w, r, http.StatusOK, func(ctx context.Context, spec lorebooks.Spec) (any, error) {
		entry, err := h.deps.Lorebooks.UpdateEntry(ctx, target, name, spec)
		if err != nil {
			return nil, err
		}
		return entryFrom(entry, target), nil
	})
}

// previewCompressionRequest is the compressed-text preview body.
type previewCompressionRequest struct {
	Text string  `json:"text"`
	Rate float64 `json:"rate"`
}

// previewLorebookCompression returns a compressed candidate without writing it.
// An omitted rate uses the profile's effective Scroll compression level, the
// same owner the request path uses; "off" has no keep rate to preview.
func (h *handlers) previewLorebookCompression(w http.ResponseWriter, r *http.Request) {
	route(w, r, http.StatusOK, func(ctx context.Context, req previewCompressionRequest) (any, error) {
		if strings.TrimSpace(req.Text) == "" {
			return nil, fmt.Errorf("%w: text is required", apperr.ErrValidation)
		}
		if req.Rate == 0 {
			level := h.effectiveScroll(ctx).Budget.Compression
			req.Rate = compressor.KeepForLevel(level)
			if req.Rate <= 0 {
				return nil, fmt.Errorf("%w: compression is off; set a Scroll compression level", apperr.ErrValidation)
			}
		}
		if req.Rate < 0.1 || req.Rate > 0.9 {
			return nil, fmt.Errorf("%w: rate must be 0.1..0.9", apperr.ErrValidation)
		}
		out, err := h.deps.Lorebooks.PreviewCompress(ctx, req.Text, req.Rate)
		if err != nil {
			return nil, err
		}
		return map[string]any{"compressed": out, "rate": req.Rate}, nil
	})
}

// deleteLorebookEntry deletes one entry.
func (h *handlers) deleteLorebookEntry(w http.ResponseWriter, r *http.Request) {
	target, ok := targetOrFail(w, r)
	if !ok {
		return
	}
	name, err := entryName(r)
	if err != nil {
		writeError(w, err)
		return
	}
	entry, found, err := h.deps.Lorebooks.GetEntry(r.Context(), target, name)
	if err != nil {
		writeError(w, err)
		return
	}
	if !found {
		writeJSON(w, http.StatusNotFound, errorBody{Error: "not found"})
		return
	}
	if err := h.deps.Lorebooks.DeleteEntry(r.Context(), target, entry.Name); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
