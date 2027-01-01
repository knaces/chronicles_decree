package provider

import (
	"context"
	"errors"
	"fmt"
	"io"
	"strings"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/scroll"
	vals "chronicles-decree/server/internal/values"
)

// OpenChatRequest is one provider chat execution request resolved by the
// caller (connection id, rendered messages, stream flag, and optional cache
// hints). The provider layer performs no prompt logic and no retries.
type OpenChatRequest struct {
	ConnectionID       string
	Messages           []api.Message
	Stream             bool
	PreviousResponseID string
	PromptCacheKey     string
	Breakpoints        scroll.BreakpointPolicy
	Overrides          *ChatOptionOverrides
	// ContextSize is the size the prompt was built for; 0 is the connection's.
	ContextSize int
	// WebSearch lets the provider search the web while the model answers.
	WebSearch bool
	// Tag attributes the call to a chat for usage recording; calls without a
	// chat are not recorded.
	Tag CallTag
}

// ChatOptionOverrides carries strict per-call option overrides. An override
// replaces the stored connection value for that field on this call only
// (including a stored extra_params value) and never mutates stored options.
type ChatOptionOverrides struct {
	// MaxTokens caps the output tokens for this call.
	MaxTokens *int
}

// validateChatOverrides rejects invalid per-call override values before any
// upstream work happens.
func validateChatOverrides(overrides *ChatOptionOverrides) error {
	if overrides == nil || overrides.MaxTokens == nil {
		return nil
	}
	if *overrides.MaxTokens <= 0 {
		return apperr.Validation("invalid options", "max_tokens must be > 0")
	}
	return nil
}

// StreamEvent is one normalized provider stream event.
type StreamEvent = api.StreamEvent

// ChatStream is an open provider chat stream. OpenChat returns only after
// upstream status/stream validation and the first deliverable event are known,
// so every error returned from OpenChat is pre-delta. Terminal metadata
// (ResponseID, Usage, FinalText) is available after done.
type ChatStream struct {
	ResponseID   string
	FinishReason string
	Usage        *api.Usage
	FinalText    string

	stream *api.ChatStream
	errs   errorReporter
	call   *callTracker
}

// OpenChat opens one provider chat request for a resolved connection. Errors
// are mapped to typed application errors (upstream classification included via
// ErrorRetry); the provider never retries internally.
func (m *Manager) OpenChat(ctx context.Context, req OpenChatRequest) (*ChatStream, error) {
	if err := validateChatOverrides(req.Overrides); err != nil {
		return nil, err
	}
	target, err := m.resolveUpstreamTarget(ctx, req.ConnectionID)
	if err != nil {
		return nil, err
	}
	apiReq, err := buildChatRequest(target.connection, req)
	if err == nil {
		api.KeepSettings(apiReq.Typed, m.sentSettings(target.apiRow, target.connection.Model))
		apiReq.ReplyRoom = m.replyRoom(target, req)
		m.fitReplySize(apiReq, target, req)
		if isOpenAI(target.apiRow.BaseURL) {
			nameCompletionLimit(apiReq.Typed)
			nameCompletionLimit(apiReq.Overrides)
		}
	}
	if err != nil {
		return nil, err
	}
	if req.WebSearch {
		if err := enableWebSearch(target.protocol, apiReq); err != nil {
			return nil, err
		}
	}
	apiReq.CacheControl = cacheControlFor(target.protocol, target.connection.Model,
		connectionOptionsMap(target.connection.Options), req.Breakpoints)
	apiReq.NoStreamOptions = refusesStreamOptions(target.apiRow.BaseURL)
	target.headers = sessionHeaders(target.headers, target.apiRow.BaseURL, req.Tag.ChatID, req.ConnectionID)
	target.headers = chatGPTHeaders(target.headers, target.apiRow.Protocol, apiReq)
	errs := m.errorReporter(target.auth, target.headers)
	call := m.trackCall(ctx, req, target, apiReq)
	stream, err := m.client.OpenChat(ctx, target.protocol, target.endpoint, target.auth, target.headers, apiReq)
	if err != nil {
		appErr := errs.appError(ctx, err)
		call.finish(nil, callStatus(ctx), appErr)
		return nil, appErr
	}
	return &ChatStream{stream: stream, errs: errs, call: call}, nil
}

// enableWebSearch adds the protocol's search field. A connection whose own
// extra parameters already set that field keeps its choice.
func enableWebSearch(protocol api.Protocol, req *api.Request) error {
	if search, ok := protocol.(api.WebSearchProtocol); ok {
		if key, value, ok := search.WebSearchField(); ok {
			if _, set := req.Params[key]; !set {
				if req.Params == nil {
					req.Params = map[string]any{}
				}
				req.Params[key] = value
			}
			return nil
		}
	}
	return apperr.Validation("This connection's provider cannot search the web", "web_search")
}

// WebSearchProtocols lists the API protocols whose provider can search the web.
func (m *Manager) WebSearchProtocols() []string { return m.reg.WebSearchProtocols() }

// ChatResult is the terminal result of one non-stream provider chat call.
type ChatResult struct {
	Usage        api.Usage
	ResponseID   string
	Text         string
	FinishReason string
}

// OutputCapped reports a finish reason that means the output limit cut the
// answer off.
func OutputCapped(reason string) bool {
	switch strings.ToLower(strings.TrimSpace(reason)) {
	case "length", "max_tokens", "max_output_tokens", "max_length", "output_cap":
		return true
	default:
		return false
	}
}

// OpenChatOnce performs one non-stream provider chat call and returns its text,
// the normalized usage, and the response id. The response id is never recorded
// into scroll. The provider never retries and
// does not learn throttle state here.
func (m *Manager) OpenChatOnce(ctx context.Context, req OpenChatRequest) (ChatResult, error) {
	if err := validateChatOverrides(req.Overrides); err != nil {
		return ChatResult{}, err
	}
	req.Stream = false
	stream, err := m.OpenChat(ctx, req)
	if err != nil {
		return ChatResult{}, err
	}
	defer func() { _ = stream.Close() }()
	var text strings.Builder
	for {
		ev, err := stream.Next(ctx)
		if err != nil {
			if errors.Is(err, io.EOF) {
				break
			}
			return ChatResult{}, err
		}
		if ev.Kind == "text" {
			text.WriteString(ev.Text)
		}
	}
	out := ChatResult{ResponseID: stream.ResponseID, Text: stream.FinalText, FinishReason: stream.FinishReason}
	if out.Text == "" {
		out.Text = text.String()
	}
	if stream.Usage != nil {
		out.Usage = *stream.Usage
	}
	return out, nil
}

// connectionRequestBase is the shared connection/API/protocol resolution for
// provider request paths before secret and transport assembly.
type connectionRequestBase struct {
	connection Connection
	apiRow     API
	protocol   api.Protocol
}

// upstreamTarget is the fully resolved provider call target shared by chat and
// image execution: connection, API, protocol, secret auth, endpoint, and
// merged headers.
type upstreamTarget struct {
	connectionRequestBase
	endpoint api.Endpoint
	auth     api.Auth
	headers  map[string]string
}

func (m *Manager) resolveConnectionRequestBase(ctx context.Context, connectionID string) (connectionRequestBase, error) {
	id := strings.TrimSpace(connectionID)
	if id == "" {
		return connectionRequestBase{}, apperr.Validation("invalid connection", "connection_id is required")
	}
	conn, err := m.GetConnection(ctx, id)
	if err != nil {
		return connectionRequestBase{}, err
	}
	return m.connectionBase(ctx, conn)
}

// connectionBase resolves the API and protocol of a connection already read.
func (m *Manager) connectionBase(ctx context.Context, conn Connection) (connectionRequestBase, error) {
	apiRow, err := m.GetAPI(ctx, conn.APIID)
	if err != nil {
		return connectionRequestBase{}, err
	}
	if err := validateStoredEndpointMode(apiRow); err != nil {
		return connectionRequestBase{}, err
	}
	if err := m.checkClientHost(apiRow); err != nil {
		return connectionRequestBase{}, err
	}
	protocol, err := m.protocolFor(apiRow)
	if err != nil {
		return connectionRequestBase{}, err
	}
	return connectionRequestBase{connection: conn, apiRow: apiRow, protocol: protocol}, nil
}

// finishUpstreamTarget decrypts the API secret and assembles the endpoint,
// auth header, and merged headers from the shared base resolution.
func (m *Manager) finishUpstreamTarget(ctx context.Context, base connectionRequestBase) (upstreamTarget, error) {
	secretValue, err := m.decryptSecret(ctx, base.apiRow)
	if err != nil {
		return upstreamTarget{}, err
	}
	return upstreamTarget{
		connectionRequestBase: base,
		endpoint:              m.endpointFor(base.apiRow),
		auth:                  authFor(base.apiRow, secretValue),
		headers:               mergedHeaders(base.apiRow, &base.connection),
	}, nil
}

// resolveUpstreamTarget resolves connection, API, protocol, secret, endpoint,
// auth, and headers through the single shared provider resolution helper.
func (m *Manager) resolveUpstreamTarget(ctx context.Context, connectionID string) (upstreamTarget, error) {
	base, err := m.resolveConnectionRequestBase(ctx, connectionID)
	if err != nil {
		return upstreamTarget{}, err
	}
	return m.finishUpstreamTarget(ctx, base)
}

// koboldMinReply is the least KoboldCpp is told it may answer with.
const koboldMinReply = 1024

// replyRoom is what KoboldCpp may answer with: what its window has left beside
// the prompt. Without it KoboldCpp stops at its own short default. Counts are
// estimates for most local models, and a server trims the prompt when both do
// not fit, so a quarter of the prompt's count stays out of it. It has no part
// in how the prompt is built.
//
// Anthropic requires a limit: the longest answer the model can write, as far as
// its window has room. Thinking counts toward it, and only what is written costs.
func (m *Manager) replyRoom(target upstreamTarget, req OpenChatRequest) int {
	conn := target.connection
	if target.apiRow.Protocol == api.ProtocolAnthropic {
		window, longest := m.ModelLimits(api.ProtocolAnthropic, conn)
		if window <= 0 || longest <= 0 {
			return longest
		}
		return replyFit(longest, window, m.promptSize(conn, req.Messages))
	}
	if target.apiRow.Protocol != api.ProtocolKoboldCpp {
		return 0
	}
	size := req.ContextSize
	if size <= 0 {
		size = m.HeldContextSize(target.apiRow.Protocol, conn)
	}
	used := m.promptSize(conn, req.Messages)
	return max(size-used-used/4, koboldMinReply)
}

func (m *Manager) promptSize(conn Connection, messages []api.Message) int {
	counter := m.tok.ForConnection(conn.Tokenizer, conn.Model)
	used := 0
	for _, message := range messages {
		used += counter.Count(message.Content)
	}
	return used
}

// fitReplySize lowers the response size of one request when the model's window
// has less left beside this prompt, so a large setting cannot make the provider
// refuse it. The stored setting and the prompt stay as they are.
func (m *Manager) fitReplySize(apiReq *api.Request, target upstreamTarget, req OpenChatRequest) {
	size, ok := vals.IntValue(connectionOptionsMap(target.connection.Options)["max_tokens"])
	if req.Overrides != nil && req.Overrides.MaxTokens != nil {
		size, ok = *req.Overrides.MaxTokens, true
	}
	if !ok || size <= 0 {
		return
	}
	window, _ := m.ModelLimits(target.apiRow.Protocol, target.connection)
	if window <= 0 {
		return
	}
	if room := replyFit(size, window, m.promptSize(target.connection, req.Messages)); room < size {
		if apiReq.Overrides == nil {
			apiReq.Overrides = map[string]any{}
		}
		apiReq.Overrides["max_tokens"] = room
	}
}

// replyFit is the response size that fits a window beside a prompt, at least
// the reply buffer. Counts are estimates, so a twentieth of the prompt stays
// spare.
func replyFit(size, window, prompt int) int {
	return min(size, max(window-prompt-prompt/20, replyBuffer(window)))
}

// buildChatRequest maps stored connection options and request hints to the
// canonical api.Request. All stored option keys except extra_params go into
// Typed; extra_params entries go into Params (which merge after typed fields).
// Per-call overrides go into Overrides, which merge last and win for their
// field; stored options are never mutated.
func buildChatRequest(conn Connection, req OpenChatRequest) (*api.Request, error) {
	options := connectionOptionsMap(conn.Options)
	typed := map[string]any{}
	params := map[string]any{}
	for key, value := range options {
		if key == optionPDFInput {
			continue // the app's own; no provider field
		}
		if key == "extra_params" {
			if value == nil {
				continue
			}
			extra, ok := value.(map[string]any)
			if !ok {
				return nil, apperr.Internal(fmt.Errorf("provider: connection extra_params is not an object"))
			}
			for extraKey, extraValue := range extra {
				params[extraKey] = extraValue
			}
			continue
		}
		typed[key] = value
	}
	if value := strings.TrimSpace(req.PreviousResponseID); value != "" {
		typed["previous_response_id"] = value
	}
	if value := strings.TrimSpace(req.PromptCacheKey); value != "" {
		typed["prompt_cache_key"] = value
	}
	if len(typed) == 0 {
		typed = nil
	}
	if len(params) == 0 {
		params = nil
	}
	var overrides map[string]any
	if req.Overrides != nil && req.Overrides.MaxTokens != nil {
		overrides = map[string]any{"max_tokens": *req.Overrides.MaxTokens}
	}
	return &api.Request{
		Kind:            "chat",
		Stream:          req.Stream,
		Model:           conn.Model,
		Messages:        req.Messages,
		Typed:           typed,
		Params:          params,
		ProviderRouting: conn.ProviderConfig.RoutingMap(),
		Session:         sessionID(req.Tag.ChatID),
		Overrides:       overrides,
	}, nil
}

// Next delivers the next event from the underlying stream and mirrors terminal
// metadata. Inner errors map through the error reporter; done is followed by
// io.EOF.
func (s *ChatStream) Next(ctx context.Context) (api.StreamEvent, error) {
	if s == nil || s.stream == nil {
		return api.StreamEvent{}, io.EOF
	}
	ev, err := s.stream.Next(ctx)
	if err != nil {
		if errors.Is(err, io.EOF) {
			return api.StreamEvent{}, io.EOF
		}
		appErr := s.errs.appError(ctx, err)
		s.call.finish(s.stream, callStatus(ctx), appErr)
		return api.StreamEvent{}, appErr
	}
	s.FinalText = s.stream.FinalText
	s.Usage = s.stream.Usage
	if s.stream.ResponseID != "" {
		s.ResponseID = s.stream.ResponseID
	}
	if s.stream.FinishReason != "" {
		s.FinishReason = s.stream.FinishReason
	}
	if ev.Kind == "done" && ev.ResponseID == "" && s.ResponseID != "" {
		ev.ResponseID = s.ResponseID
	}
	if ev.Kind == "done" && ev.FinishReason == "" && s.FinishReason != "" {
		ev.FinishReason = s.FinishReason
	}
	s.call.observe(ev)
	if ev.Kind == "done" {
		s.call.finish(s.stream, CallOK, nil)
	}
	return ev, nil
}

// Close releases the underlying stream and upstream body; idempotent.
func (s *ChatStream) Close() error {
	if s == nil || s.stream == nil {
		return nil
	}
	// A stream closed before its done event was abandoned by the caller.
	s.call.finish(s.stream, CallCanceled, nil)
	return s.stream.Close()
}
