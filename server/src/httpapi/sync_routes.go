// Chat sync routes: snapshot, health, slot select/candidate delete, and the
// chat-wide SSE stream.
package httpapi

import (
	"fmt"
	"net/http"
	"strconv"
	"time"
)

// getCapabilities lets the client opt into the Phase 2 sync path without
// changing any old route.
func (h *handlers) getCapabilities(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]int{"chat_sync": 1})
}

type selectSyncSlotRequest struct {
	CandidateID string `json:"candidate_id"`
}

// selectSyncSlot makes one swipe candidate the committed text of its row.
func (h *handlers) selectSyncSlot(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	var req selectSyncSlotRequest
	if !decodeBody(w, r, &req) {
		return
	}
	turn, err := h.deps.Chats.SelectCurrentCandidate(r.Context(), chatID, r.PathValue("slot"), req.CandidateID)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"turn": turn})
}

// deleteSyncCandidate removes one unselected swipe candidate from the live
// buffer and reindexes. Slot and candidate ids pass through raw: the slot-key
// alphabet is minted by chat and must not be reinterpreted.
func (h *handlers) deleteSyncCandidate(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	index, total, err := h.deps.Chats.DeleteCandidate(r.Context(), chatID,
		r.PathValue("slot"), r.PathValue("candidateID"))
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]int{"index": index, "total": total})
}

func (h *handlers) getChatSync(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	snap, err := h.deps.Chats.SyncSnapshot(r.Context(), chatID)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, snap)
}

func (h *handlers) checkChatSync(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	epoch, ok := queryInt64(w, r.URL.Query().Get("epoch"), "epoch")
	if !ok {
		return
	}
	seq, ok := queryInt64(w, r.URL.Query().Get("seq"), "seq")
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, h.deps.Chats.SyncCheck(chatID, epoch, seq))
}

// queryInt64 parses an optional non-negative int64 query value.
func queryInt64(w http.ResponseWriter, raw, name string) (int64, bool) {
	if raw == "" {
		return 0, true
	}
	v, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || v < 0 {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid " + name})
		return 0, false
	}
	return v, true
}

func (h *handlers) chatSyncEvents(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	after, ok := queryInt64(w, r.URL.Query().Get("after"), "after")
	if !ok {
		return
	}
	epoch, ok := queryInt64(w, r.URL.Query().Get("epoch"), "epoch")
	if !ok {
		return
	}
	sub, err := h.deps.Chats.SubscribeSync(r.Context(), chatID, after, epoch)
	if err != nil {
		writeError(w, err)
		return
	}
	defer sub.Close()

	sseHeaders(w)
	w.WriteHeader(http.StatusOK)
	skip := int64(0)
	if sub.Snapshot != nil {
		skip = sub.Snapshot.Seq
		if err := writeSSE(w, sseEvent{ID: skip, Event: "sync_snapshot", Data: jsonData(sub.Snapshot)}); err != nil {
			return
		}
	} else {
		for _, ev := range sub.Replay {
			if err := writeSSE(w, sseEvent{ID: ev.Seq, Event: ev.Name, Data: jsonData(ev.Data)}); err != nil {
				return
			}
			skip = ev.Seq
		}
	}

	heartbeat := time.NewTicker(15 * time.Second)
	defer heartbeat.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-heartbeat.C:
			if _, err := fmt.Fprint(w, ": ping\n\n"); err != nil {
				return
			}
			if f, ok := w.(http.Flusher); ok {
				f.Flush()
			}
		case ev, open := <-sub.Live:
			if !open {
				return
			}
			if ev.Seq <= skip {
				continue
			}
			if err := writeSSE(w, sseEvent{ID: ev.Seq, Event: ev.Name, Data: jsonData(ev.Data)}); err != nil {
				return
			}
			skip = ev.Seq
		}
	}
}
