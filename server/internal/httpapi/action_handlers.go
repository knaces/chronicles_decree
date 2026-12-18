package httpapi

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/generation"
)

func generationOf(c *Call) (*generation.Manager, error) {
	if c.Space == nil || c.Space.Generation == nil {
		return nil, apperr.NotConfigured("generation is not configured")
	}
	return c.Space.Generation, nil
}

func jobIDParam(c *Call) (string, error) {
	return chatParam(c, "jobID", "job id")
}

// acceptsEventStream reports whether the request Accept header asks for an SSE
// response.
func acceptsEventStream(r *http.Request) bool {
	if r == nil {
		return false
	}
	for _, value := range r.Header.Values("Accept") {
		if strings.Contains(strings.ToLower(value), "text/event-stream") {
			return true
		}
	}
	return false
}

// parseLastEventID parses the Last-Event-ID header as a non-negative event
// cursor. An absent or empty header yields 0; malformed values are validation
// errors.
func parseLastEventID(c *Call) (int64, error) {
	if c == nil || c.Request == nil {
		return 0, nil
	}
	raw := strings.TrimSpace(c.Request.Header.Get("Last-Event-ID"))
	if raw == "" {
		return 0, nil
	}
	cursor, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || cursor < 0 {
		return 0, apperr.Validation("invalid last event id", "Last-Event-ID must be a non-negative integer")
	}
	return cursor, nil
}

// eventStreamSource is the read side of one job/action event stream consumed
// by pumpEventSource (satisfied by *generation.EventStream).
type eventStreamSource interface {
	Next(ctx context.Context) (int64, string, []byte, error)
	Close()
}

// pumpEventStream writes one generation EventStream as SSE frames.
func pumpEventStream(c *Call, stream *generation.EventStream) error {
	return pumpEventSource(c, stream)
}

// pumpEventSource writes one event stream as SSE frames. It returns nil on
// normal EOF, client detach, or a write failure so the job continues
// independently of the transport. A failure after headers emits an error event
// followed by one terminal event.
func pumpEventSource(c *Call, stream eventStreamSource) error {
	w := newSSEWriter(c)
	w.Start()
	defer w.Close()
	var lastSeq int64
	for {
		seq, event, data, err := stream.Next(c.Context)
		if err != nil {
			if errors.Is(err, io.EOF) {
				return nil
			}
			if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) ||
				c.Context.Err() != nil {
				return nil
			}
			next := seq
			if next <= lastSeq {
				next = lastSeq + 1
			}
			failure := map[string]any{
				"error": "event stream failed",
				"code":  string(apperr.CodeInternal),
			}
			if werr := w.Write(next, "error", failure); werr != nil {
				return nil
			}
			_ = w.Write(next+1, "error", failure)
			return nil
		}
		if seq > lastSeq {
			lastSeq = seq
		}
		if err := w.WriteData(seq, event, data); err != nil {
			return nil
		}
	}
}

func (h *handlers) submitAction(c *Call, req ActionRequest, owner generation.Owner) error {
	gen, err := generationOf(c)
	if err != nil {
		return err
	}
	streamResponse := acceptsEventStream(c.Request)
	var cursor int64
	if streamResponse {
		cursor, err = parseLastEventID(c)
		if err != nil {
			return err
		}
	}
	res, err := gen.Submit(c.Context, generation.SubmitRequest{
		Owner:          owner,
		Type:           req.Type,
		Payload:        req.Payload,
		IdempotencyKey: c.Request.Header.Get("Idempotency-Key"),
		RequestID:      c.RequestID,
	})
	if err != nil {
		return err
	}
	if !streamResponse {
		writeJSONBody(c.ResponseWriter, http.StatusAccepted, actionDTO(res.Action))
		return nil
	}
	stream, err := gen.OpenActionStream(c.Context, owner, res.Action.ID, cursor)
	if err != nil {
		return err
	}
	defer stream.Close()
	return pumpEventStream(c, stream)
}

func (h *handlers) submitChatAction(c *Call, req ActionRequest) error {
	chatID, err := chatIDParam(c)
	if err != nil {
		return err
	}
	return h.submitAction(c, req, generation.Owner{Kind: generation.OwnerChat, ID: chatID})
}

func (h *handlers) submitCharacterAction(c *Call, req ActionRequest) error {
	characterID, err := chatParam(c, "id", "character id")
	if err != nil {
		return err
	}
	return h.submitAction(c, req, generation.Owner{Kind: generation.OwnerCharacter, ID: characterID})
}

func (h *handlers) submitUniverseAction(c *Call, req ActionRequest) error {
	universeID, err := chatParam(c, "id", "universe id")
	if err != nil {
		return err
	}
	return h.submitAction(c, req, generation.Owner{Kind: generation.OwnerUniverse, ID: universeID})
}

func (h *handlers) submitGuidedAction(c *Call, req ActionRequest) error {
	return h.submitAction(c, req, generation.Owner{Kind: generation.OwnerGuided})
}

func (h *handlers) getJob(c *Call, _ NoRequest) (JobResponse, error) {
	gen, err := generationOf(c)
	if err != nil {
		return JobResponse{}, err
	}
	jobID, err := jobIDParam(c)
	if err != nil {
		return JobResponse{}, err
	}
	view, err := gen.GetJob(c.Context, jobID)
	if err != nil {
		return JobResponse{}, err
	}
	return jobDTO(view), nil
}

func (h *handlers) jobEvents(c *Call, _ NoRequest) error {
	gen, err := generationOf(c)
	if err != nil {
		return err
	}
	jobID, err := jobIDParam(c)
	if err != nil {
		return err
	}
	cursor, err := parseLastEventID(c)
	if err != nil {
		return err
	}
	stream, err := gen.OpenJobStream(c.Context, jobID, cursor)
	if err != nil {
		return err
	}
	defer stream.Close()
	return pumpEventStream(c, stream)
}
