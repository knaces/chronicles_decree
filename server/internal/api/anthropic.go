package api

import (
	"encoding/json"
	"io"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// ProtocolAnthropic is Anthropic's own Messages API, which caches a prompt up to
// marked places. Its OpenAI-compatible address does not.
const ProtocolAnthropic = "anthropic"

// anthropicVersion is the version of the API the requests are written for. The
// next one (2026-10-21) takes no temperature for any model, this one still does
// for those before Claude 4.7.
const anthropicVersion = "2023-06-01"

// anthropicReply is the reply limit when no other is known: the API requires
// one, and every current model can write this much.
const anthropicReply = 64000

type anthropicProtocol struct{}

func (anthropicProtocol) Name() string { return ProtocolAnthropic }

func (anthropicProtocol) onlyChats() {}

// FixedBasePath is where a program with the same API keeps it.
func (anthropicProtocol) FixedBasePath() string { return "/v1" }

func (anthropicProtocol) RequestHeaders() map[string]string {
	return map[string]string{"Anthropic-Version": anthropicVersion}
}

func (anthropicProtocol) DocumentsCacheBreakpoints(string) bool { return true }

func (anthropicProtocol) ChatPath(*Request) (string, error) { return "/messages", nil }

type anthropicSource struct {
	Type      string `json:"type"`
	MediaType string `json:"media_type"`
	Data      string `json:"data"`
}

type anthropicBlock struct {
	Type         string             `json:"type"`
	Text         string             `json:"text,omitempty"`
	Title        string             `json:"title,omitempty"`
	Source       *anthropicSource   `json:"source,omitempty"`
	CacheControl *cacheControlField `json:"cache_control,omitempty"`
}

type anthropicMessage struct {
	Role    string           `json:"role"`
	Content []anthropicBlock `json:"content"`
}

// Frame sends the system text the prompt opens with as the system field. Later
// system text becomes user text at its place: only some models take a system
// message there, and none before a user message, where the tail of a prompt has
// it. A message always becomes the same blocks whatever follows it, so what was
// cached is found again on the next turn.
func (p anthropicProtocol) Frame(req *Request) (map[string]any, error) {
	opening := 0
	for opening < len(req.Messages) && req.Messages[opening].Role == "system" && len(req.Messages[opening].Files) == 0 {
		opening++
	}
	if opening == len(req.Messages) {
		opening = 0 // instructions alone still need something to answer
	}
	breaks := map[int][]int{}
	var control *cacheControlField
	if req.CacheControl != nil {
		breaks = placeCacheBreaks(req.Messages, func(string) bool { return true })
		control = req.CacheControl.wire()
	}
	var system []anthropicBlock
	messages := []anthropicMessage{}
	for i, msg := range req.Messages {
		blocks := anthropicBlocks(msg, breaks[i], control)
		if len(blocks) == 0 {
			continue
		}
		if i < opening {
			system = joinBlocks(system, blocks)
			continue
		}
		role := "user"
		if msg.Role == "assistant" {
			role = "assistant"
		}
		if len(messages) == 0 && role == "assistant" {
			// A chat that opens with a greeting: a conversation starts with the user.
			messages = append(messages, anthropicMessage{Role: "user", Content: []anthropicBlock{{Type: "text", Text: "."}}})
		}
		if n := len(messages); n > 0 && messages[n-1].Role == role {
			messages[n-1].Content = joinBlocks(messages[n-1].Content, blocks)
		} else {
			messages = append(messages, anthropicMessage{Role: role, Content: blocks})
		}
	}
	reply := req.ReplyRoom
	if reply <= 0 {
		reply = anthropicReply
	}
	body := map[string]any{"model": req.Model, "messages": messages, "max_tokens": reply, "stream": req.Stream}
	if len(system) > 0 {
		body["system"] = system
	}
	for key, value := range anthropicModelOptions(req.Model, req.Typed) {
		body[key] = value
	}
	return body, nil
}

// joinBlocks puts the blocks of the next message of a role behind those before.
// Blocks are read as one text, so an empty line keeps the messages apart.
func joinBlocks(before, next []anthropicBlock) []anthropicBlock {
	if len(before) > 0 && next[0].Type == "text" {
		next[0].Text = "\n\n" + next[0].Text
	}
	return append(before, next...)
}

// anthropicBlocks renders a message as its files and its text, cut at the cache
// breaks. The API refuses a text block of white space alone, so such a piece
// goes with the next one, or away at the end.
func anthropicBlocks(msg Message, breaks []int, control *cacheControlField) []anthropicBlock {
	var out []anthropicBlock
	for _, file := range msg.Files {
		out = append(out, anthropicBlock{Type: "document", Title: file.Name, Source: &anthropicSource{
			Type: "base64", MediaType: "application/pdf", Data: file.Data,
		}})
	}
	start := 0
	add := func(end int, mark *cacheControlField) {
		if text := msg.Content[start:end]; strings.TrimSpace(text) != "" {
			out = append(out, anthropicBlock{Type: "text", Text: text, CacheControl: mark})
			start = end
		}
	}
	for _, end := range breaks {
		add(end, control)
	}
	add(len(msg.Content), nil)
	return out
}

var claudeVersion = regexp.MustCompile(`claude-(?:[a-z]+-)?(\d{1,2})(?:[-.](\d{1,2}))?(?:$|[^0-9])`)

// claudeAtLeast reports whether a model is of a version or later. A name that
// tells none counts as new: new models take the fewest settings.
func claudeAtLeast(model string, major, minor int) bool {
	found := claudeVersion.FindStringSubmatch(strings.ToLower(model))
	if found == nil {
		return true
	}
	hasMajor, _ := strconv.Atoi(found[1])
	hasMinor, _ := strconv.Atoi(found[2])
	return hasMajor > major || (hasMajor == major && hasMinor >= minor)
}

// anthropicModelOptions are the settings whose form depends on the model:
// thinking, effort and sampling. What a model refuses stays out, except a
// thinking level, which the editor offers only where the model has it.
func anthropicModelOptions(model string, typed map[string]any) map[string]any {
	out := map[string]any{}
	effort, _ := typed["reasoning_effort"].(string)
	on, stated := typed["thinking"].(bool)
	thinks := false
	switch {
	case effort == "none" || (effort == "" && stated && !on):
		kind := "disabled"
		if strings.Contains(strings.ToLower(model), "sonnet-5-5") {
			kind = "between_tools" // this model's word for it
		}
		out["thinking"] = map[string]any{"type": kind}
	case claudeAtLeast(model, 5, 0), claudeAtLeast(model, 4, 6) && (effort != "" || on):
		// From Claude 5 on this is what the model does anyway. Without display
		// the thinking arrives as empty text.
		thinking := map[string]any{"type": "adaptive"}
		if show, set := typed["include_reasoning"].(bool); !set || show {
			thinking["display"] = "summarized"
		}
		out["thinking"], thinks = thinking, true
	}
	switch effort {
	case "", "none":
	case "minimal":
		out["output_config"] = map[string]any{"effort": "low"}
	default:
		out["output_config"] = map[string]any{"effort": effort}
	}
	if thinks || claudeAtLeast(model, 4, 7) {
		return out
	}
	// One of temperature and top P, never both.
	if temperature, ok := typed["temperature"].(float64); ok {
		out["temperature"] = min(temperature, 1)
	} else if topP, ok := typed["top_p"]; ok {
		out["top_p"] = topP
	}
	if topK, ok := typed["top_k"]; ok {
		out["top_k"] = topK
	}
	return out
}

// MapTyped keeps the options every model takes; Frame adds those that depend on
// the model.
func (anthropicProtocol) MapTyped(typed map[string]any) map[string]any {
	out := map[string]any{}
	if limit, ok := typed["max_tokens"]; ok {
		out["max_tokens"] = limit
	}
	var stops []string
	switch list := typed["stop"].(type) {
	case []string:
		stops = slices.Clone(list)
	case []any:
		for _, each := range list {
			if text, ok := each.(string); ok {
				stops = append(stops, text)
			}
		}
	}
	// White space alone is refused as a stop.
	stops = slices.DeleteFunc(stops, func(s string) bool { return strings.TrimSpace(s) == "" })
	if len(stops) > 0 {
		out["stop_sequences"] = stops
	}
	return out
}

func (anthropicProtocol) MapRouting(map[string]any, string) map[string]any { return nil }

type anthropicReplyWire struct {
	ID      string `json:"id"`
	Model   string `json:"model"`
	Content []struct {
		Type     string `json:"type"`
		Text     string `json:"text"`
		Thinking string `json:"thinking"`
	} `json:"content"`
	anthropicStop
	Usage json.RawMessage `json:"usage"`
}

type anthropicStop struct {
	Reason  string `json:"stop_reason"`
	Details struct {
		Category    string `json:"category"`
		Explanation string `json:"explanation"`
	} `json:"stop_details"`
}

// finish tells the usage and how the answer ended.
func (s anthropicStop) finish(id, model string, usage json.RawMessage, emit func(StreamEvent) error) error {
	var counts usageWire
	if len(usage) > 0 && json.Unmarshal(usage, &counts) == nil {
		if total := counts.usage(); total != nil {
			if err := emit(StreamEvent{Kind: "usage", Usage: total}); err != nil {
				return err
			}
		}
	}
	reason := s.Reason
	switch reason {
	case "refusal":
		text := "Claude declined to answer"
		if s.Details.Category != "" {
			text += " (" + s.Details.Category + ")"
		}
		return emitError(emit, &UpstreamError{
			Status: 200, Code: "refusal", Type: "refusal", Message: SanitizeSummary(text), providerText: s.Details.Explanation,
		})
	case "tool_use":
		return emitError(emit, UnsupportedToolCallsError())
	case "end_turn", "stop_sequence":
		reason = "stop"
	case "model_context_window_exceeded":
		reason = "length"
	}
	return emit(StreamEvent{Kind: "done", ResponseID: id, FinishReason: reason, ServedModel: model})
}

// anthropicError is an error inside an answer that began with status 200. The
// passing ones get the status they have elsewhere, so they are tried again.
func anthropicError(raw json.RawMessage) *UpstreamError {
	ue := upstreamErrorFromRaw(raw)
	switch ue.Type {
	case "overloaded_error":
		ue.Status = 529
	case "rate_limit_error":
		ue.Status = 429
	case "api_error":
		ue.Status = 500
	case "timeout_error":
		ue.Status = 504
	}
	return ue
}

func (p anthropicProtocol) ParseChat(stream bool, r io.Reader, emit func(StreamEvent) error) error {
	if emit == nil {
		emit = func(StreamEvent) error { return nil }
	}
	if stream {
		return p.parseStream(r, emit)
	}
	raw, err := io.ReadAll(r)
	if err != nil {
		return emitError(emit, readFailure(err))
	}
	var reply struct {
		anthropicReplyWire
		Type  string          `json:"type"`
		Error json.RawMessage `json:"error"`
	}
	if err := json.Unmarshal(raw, &reply); err != nil {
		return emitError(emit, &UpstreamError{
			Status: 200, Type: "parse", Message: "provider response could not be decoded", cause: err,
		})
	}
	if HasNonEmptyRaw(reply.Error) {
		return emitError(emit, anthropicError(reply.Error))
	}
	if reply.Type != "message" {
		return emitError(emit, &UpstreamError{Status: 200, Type: "parse", Message: "provider response is not a message"})
	}
	for _, block := range reply.Content {
		event := StreamEvent{Kind: "text", Text: block.Text}
		if block.Type == "thinking" {
			event = StreamEvent{Kind: "reasoning", Text: block.Thinking}
		}
		if event.Text == "" {
			continue
		}
		if err := emit(event); err != nil {
			return err
		}
	}
	return reply.finish(reply.ID, reply.Model, reply.Usage, emit)
}

func (anthropicProtocol) parseStream(r io.Reader, emit func(StreamEvent) error) error {
	var id, model string
	var stop anthropicStop
	// The start names the prompt's tokens and the end the answer's; the later
	// figure of a field is the whole one.
	usage := map[string]json.RawMessage{}
	count := func(raw json.RawMessage) {
		var part map[string]json.RawMessage
		_ = json.Unmarshal(raw, &part)
		for key, value := range part {
			if string(value) != "null" {
				usage[key] = value
			}
		}
	}
	finished := false
	err := readSSE(r, emit, func(payload string) (bool, error) {
		var event struct {
			Type    string             `json:"type"`
			Message anthropicReplyWire `json:"message"`
			Delta   struct {
				Type     string `json:"type"`
				Text     string `json:"text"`
				Thinking string `json:"thinking"`
				anthropicStop
			} `json:"delta"`
			Usage json.RawMessage `json:"usage"`
			Error json.RawMessage `json:"error"`
		}
		if err := json.Unmarshal([]byte(payload), &event); err != nil {
			return true, emitError(emit, &UpstreamError{
				Status: 200, Type: "parse", Message: "provider stream frame could not be decoded", cause: err,
			})
		}
		switch event.Type {
		case "message_start":
			id, model = event.Message.ID, event.Message.Model
			count(event.Message.Usage)
		case "content_block_delta":
			switch {
			case event.Delta.Type == "text_delta" && event.Delta.Text != "":
				return false, emit(StreamEvent{Kind: "text", Text: event.Delta.Text})
			case event.Delta.Type == "thinking_delta" && event.Delta.Thinking != "":
				return false, emit(StreamEvent{Kind: "reasoning", Text: event.Delta.Thinking})
			}
		case "message_delta":
			count(event.Usage)
			if event.Delta.Reason != "" {
				stop = event.Delta.anthropicStop
			}
		case "message_stop":
			finished = true
			total, _ := json.Marshal(usage)
			return true, stop.finish(id, model, total, emit)
		case "error":
			finished = true
			return true, emitError(emit, anthropicError(event.Error))
		}
		return false, nil
	})
	if err == nil && !finished {
		return emitError(emit, &UpstreamError{Status: 200, Type: "read", Message: "the answer ended early"})
	}
	return err
}

// ModelsPath asks for the longest page the API gives, which holds every model.
func (anthropicProtocol) ModelsPath() string { return "/models?limit=1000" }

func (anthropicProtocol) ParseModels(body []byte) ([]Model, error) {
	type support struct {
		Supported bool `json:"supported"`
	}
	var list struct {
		Data []struct {
			ID           string          `json:"id"`
			MaxInput     flexInt         `json:"max_input_tokens"`
			MaxTokens    flexInt         `json:"max_tokens"`
			RetiresAt    json.RawMessage `json:"retires_at"`
			Capabilities *struct {
				// Its keys are the levels, beside "supported" itself.
				Effort   map[string]json.RawMessage `json:"effort"`
				Image    support                    `json:"image_input"`
				PDF      support                    `json:"pdf_input"`
				Thinking struct {
					support
					Types map[string]support `json:"types"`
				} `json:"thinking"`
			} `json:"capabilities"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &list); err != nil || list.Data == nil {
		return nil, listError("Anthropic's answer has no list of models")
	}
	out := []Model{}
	for _, row := range list.Data {
		if row.ID == "" {
			continue
		}
		model := Model{
			ID: row.ID, OwnedBy: "anthropic", ContextWindow: int64(row.MaxInput), MaxOutputTokens: int64(row.MaxTokens),
			Mode: "chat", RetiresOn: plainDate(row.RetiresAt), MetadataSource: "provider",
		}
		if can := row.Capabilities; can != nil {
			model.SupportsVision, model.SupportsReasoning = can.Image.Supported, can.Thinking.Supported
			model.TakesPDF = &can.PDF.Supported
			for _, level := range reasoningLevels {
				var has support
				if level == "none" {
					has.Supported = can.Thinking.Types["disabled"].Supported || can.Thinking.Types["between_tools"].Supported
				} else {
					_ = json.Unmarshal(can.Effort[level], &has)
				}
				if has.Supported {
					model.ReasoningEfforts = append(model.ReasoningEfforts, level)
				}
			}
			if len(model.ReasoningEfforts) == 1 && model.ReasoningEfforts[0] == "none" {
				model.ReasoningEfforts = nil // off is no choice without a level beside it
			}
		}
		out = append(out, model)
	}
	return out, nil
}

func (anthropicProtocol) UpstreamProvidersPath(string, string) (string, bool) { return "", false }

func (anthropicProtocol) ParseProviders([]byte) ([]ProviderInfo, error) { return []ProviderInfo{}, nil }
