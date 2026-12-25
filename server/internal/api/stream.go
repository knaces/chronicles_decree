package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sync"
)

// ChatStream is an open streaming (or non-streaming) chat response. OpenChat
// returns only after the request was accepted and the first deliverable event
// (or a pre-delta failure) is known; that first event is buffered and returned
// by the first Next call. ResponseID, Usage, and FinalText are updated as
// events are delivered and available after the terminal done event.
type ChatStream struct {
	ResponseID   string
	FinishReason string
	Usage        *Usage
	FinalText    string
	// ServedModel and ServedProvider are the upstream's own echo, when sent.
	ServedModel    string
	ServedProvider string

	parent context.Context
	ctx    context.Context
	cancel context.CancelFunc
	body   io.Closer

	events    chan StreamEvent
	parseDone chan error

	first       *StreamEvent
	doneYielded bool
	eof         bool

	bodyOnce  sync.Once
	bodyErr   error
	closeOnce sync.Once
}

// OpenChat sends one chat request and returns once the first deliverable event
// is available (or a pre-delta error has been classified). The protocol
// ParseChat framing path is shared with Chat; no second parser is used.
// Non-2xx responses and pre-delta parse/read/in-band errors return an
// *UpstreamError (with RetryAfter and Retryable classification) without
// emitting any events. After OpenChat returns, errors surface from Next as
// post-delta terminal failures.
func (c *Client) OpenChat(ctx context.Context, protocol Protocol, ep Endpoint, auth Auth, headers map[string]string, req *Request) (*ChatStream, error) {
	if protocol == nil {
		return nil, &UpstreamError{Message: "protocol is not registered"}
	}
	if req == nil {
		req = &Request{}
	}
	body, err := buildBody(protocol, req)
	if err != nil {
		return nil, err
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return nil, fmt.Errorf("api: encode request: %w", err)
	}
	if req.OnBody != nil {
		req.OnBody(payload)
	}
	path, err := protocol.ChatPath(req)
	if err != nil {
		return nil, err
	}
	reqCtx, cancel := c.requestContext(ctx)
	res, err := c.do(reqCtx, protocol, ep, auth, headers, http.MethodPost, path, payload, "text/event-stream, application/json")
	if err != nil {
		cancel()
		return nil, err
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		idleErrBody := newIdleReader(res.Body, c.idleTimeout(res))
		bodyText := readSnippet(idleErrBody, errorBodyLimit)
		_ = idleErrBody.Close()
		cancel()
		ue := upstreamStatusErrorWithHeader(res.StatusCode, bodyText, res.Header)
		return nil, ue
	}
	var reader io.Reader = res.Body
	var closer io.Closer = res.Body
	idle := newIdleReader(res.Body, c.idleTimeout(res))
	reader = idle
	closer = idle
	stream := &ChatStream{
		parent:    ctx,
		ctx:       reqCtx,
		cancel:    cancel,
		body:      closer,
		events:    make(chan StreamEvent),
		parseDone: make(chan error, 1),
	}
	go func() {
		err := protocol.ParseChat(req.Stream, reader, func(ev StreamEvent) error {
			if ev.Kind == "error" {
				if ev.Err != nil {
					return ev.Err
				}
				return &UpstreamError{Status: 200, Message: "unspecified", Type: "error"}
			}
			select {
			case stream.events <- ev:
				return nil
			case <-reqCtx.Done():
				return timeoutError(reqCtx, reqCtx.Err())
			}
		})
		stream.parseDone <- err
		_ = stream.closeBody()
	}()
	first, err := stream.pull(ctx)
	if err != nil {
		stream.abort()
		return nil, err
	}
	stream.first = &first
	return stream, nil
}

// Next yields the next stream event. After the terminal done event (or a
// terminal failure) subsequent calls return io.EOF. Cancellation of ctx closes
// the upstream body and returns an *UpstreamError matching the context error.
func (s *ChatStream) Next(ctx context.Context) (StreamEvent, error) {
	if s == nil {
		return StreamEvent{}, io.EOF
	}
	if s.first == nil && s.eof {
		return StreamEvent{}, io.EOF
	}
	if ctx != nil && ctx.Err() != nil {
		s.abort()
		s.eof = true
		return StreamEvent{}, timeoutError(ctx, ctx.Err())
	}
	if s.parent != nil && s.parent.Err() != nil {
		s.abort()
		s.eof = true
		return StreamEvent{}, timeoutError(s.parent, s.parent.Err())
	}
	if s.first != nil {
		ev := *s.first
		s.first = nil
		return s.deliver(ev), nil
	}
	if ctx == nil {
		ctx = context.Background()
	}
	ev, err := s.pull(ctx)
	if err != nil {
		return StreamEvent{}, err
	}
	return s.deliver(ev), nil
}

// Close cancels the request context and closes the upstream body. It is
// idempotent.
func (s *ChatStream) Close() error {
	if s == nil {
		return nil
	}
	s.closeOnce.Do(func() {
		if s.cancel != nil {
			s.cancel()
		}
	})
	return s.closeBody()
}

func (s *ChatStream) closeBody() error {
	s.bodyOnce.Do(func() {
		if s.body != nil {
			s.bodyErr = s.body.Close()
		}
	})
	return s.bodyErr
}

func (s *ChatStream) abort() {
	if s.cancel != nil {
		s.cancel()
	}
	_ = s.closeBody()
}

func (s *ChatStream) deliver(ev StreamEvent) StreamEvent {
	switch ev.Kind {
	case "text":
		s.FinalText += ev.Text
	case "usage":
		if usage, ok := usageFromEvent(ev.Usage); ok {
			s.Usage = usage
		}
	case "done":
		s.ServedModel, s.ServedProvider = ev.ServedModel, ev.ServedProvider
		if ev.ResponseID != "" {
			s.ResponseID = ev.ResponseID
		} else if s.ResponseID != "" {
			ev.ResponseID = s.ResponseID
		}
		if ev.FinishReason != "" {
			s.FinishReason = ev.FinishReason
		} else if s.FinishReason != "" {
			ev.FinishReason = s.FinishReason
		}
		s.doneYielded = true
		s.eof = true
		s.abort()
	}
	return ev
}

func usageFromEvent(value any) (*Usage, bool) {
	switch v := value.(type) {
	case *Usage:
		if v == nil {
			return nil, false
		}
		return v, true
	case Usage:
		copied := v
		return &copied, true
	default:
		return nil, false
	}
}

func (s *ChatStream) pull(ctx context.Context) (StreamEvent, error) {
	if s.eof {
		return StreamEvent{}, io.EOF
	}
	if ctx != nil && ctx.Err() != nil {
		s.abort()
		s.eof = true
		return StreamEvent{}, timeoutError(ctx, ctx.Err())
	}
	if s.parent != nil && s.parent.Err() != nil {
		s.abort()
		s.eof = true
		return StreamEvent{}, timeoutError(s.parent, s.parent.Err())
	}
	select {
	case ev := <-s.events:
		return ev, nil
	case err := <-s.parseDone:
		return s.complete(err)
	case <-s.ctx.Done():
		if s.parent != nil && s.parent.Err() != nil {
			s.abort()
			s.eof = true
			return StreamEvent{}, timeoutError(s.parent, s.parent.Err())
		}
		select {
		case err := <-s.parseDone:
			return s.complete(err)
		default:
			s.abort()
			s.eof = true
			return StreamEvent{}, timeoutError(s.ctx, s.ctx.Err())
		}
	case <-ctx.Done():
		s.abort()
		s.eof = true
		return StreamEvent{}, timeoutError(ctx, ctx.Err())
	}
}

func (s *ChatStream) complete(err error) (StreamEvent, error) {
	s.eof = true
	if err != nil {
		mapped := s.mapParseError(err)
		s.abort()
		return StreamEvent{}, mapped
	}
	s.abort()
	if !s.doneYielded {
		s.doneYielded = true
		return StreamEvent{Kind: "done", ResponseID: s.ResponseID, FinishReason: s.FinishReason}, nil
	}
	return StreamEvent{}, io.EOF
}

func (s *ChatStream) mapParseError(err error) error {
	if err == nil {
		return nil
	}
	if s.parent != nil && s.parent.Err() != nil {
		return timeoutError(s.parent, s.parent.Err())
	}
	if s.ctx != nil && s.ctx.Err() != nil {
		return timeoutError(s.ctx, s.ctx.Err())
	}
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		ctx := s.ctx
		if ctx == nil {
			ctx = context.Background()
		}
		return timeoutError(ctx, err)
	}
	var ue *UpstreamError
	if errors.As(err, &ue) {
		return ue
	}
	return &UpstreamError{Status: 200, Type: "parse", Message: err.Error(), cause: err}
}
