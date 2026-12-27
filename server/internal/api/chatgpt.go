package api

import (
	"encoding/json"
	"io"
	"strings"
)

// ProtocolChatGPT is the Responses API paid by a user's ChatGPT plan: the login
// is a sign-in instead of a key. What it accepts is on OpenAI's page
// "Preview limitations" (server/docs/chatgpt-plan.md).
const ProtocolChatGPT = "chatgpt"

type chatGPTProtocol struct{}

func (chatGPTProtocol) Name() string { return ProtocolChatGPT }

func (chatGPTProtocol) onlyChats() {}

// OnlyChats reports whether p answers chats and nothing else.
func OnlyChats(p Protocol) bool {
	_, ok := p.(interface{ onlyChats() })
	return ok
}

func (chatGPTProtocol) ChatPath(*Request) (string, error) { return "/responses", nil }

type responsesPart struct {
	Type     string `json:"type"`
	Text     string `json:"text,omitempty"`
	Filename string `json:"filename,omitempty"`
	FileData string `json:"file_data,omitempty"`
}

type responsesItem struct {
	Role    string `json:"role"`
	Content any    `json:"content"`
}

// Frame sends the system text the prompt opens with as instructions, and later
// system messages as developer ones: system items are refused. The plan only
// answers as a stream and keeps nothing.
func (chatGPTProtocol) Frame(req *Request) (map[string]any, error) {
	messages := req.Messages
	var opening []string
	for len(messages) > 0 && messages[0].Role == "system" && len(messages[0].Files) == 0 {
		opening = append(opening, messages[0].Content)
		messages = messages[1:]
	}
	input := make([]responsesItem, 0, len(messages))
	for _, msg := range messages {
		item := responsesItem{Role: msg.Role, Content: msg.Content}
		if item.Role == "system" {
			item.Role = "developer"
		}
		if len(msg.Files) > 0 {
			parts := []responsesPart{{Type: "input_text", Text: msg.Content}}
			for _, file := range msg.Files {
				parts = append(parts, responsesPart{
					Type: "input_file", Filename: file.Name, FileData: "data:application/pdf;base64," + file.Data,
				})
			}
			item.Content = parts
		}
		input = append(input, item)
	}
	if len(input) == 0 {
		// A prompt of instructions alone still needs something to answer.
		input = append(input, responsesItem{Role: "developer", Content: strings.Join(opening, "\n\n")})
		opening = nil
	}
	body := map[string]any{"model": req.Model, "input": input, "store": false, "stream": true}
	if len(opening) > 0 {
		body["instructions"] = strings.Join(opening, "\n\n")
	}
	return body, nil
}

// MapTyped keeps the options the plan takes. Temperature, top P, a reply limit
// and the rest are refused there, so they stay out.
func (chatGPTProtocol) MapTyped(typed map[string]any) map[string]any {
	out := map[string]any{}
	if effort, ok := typed["reasoning_effort"].(string); ok && effort != "" {
		out["reasoning"] = map[string]any{"effort": effort}
	}
	if key, ok := typed["prompt_cache_key"]; ok {
		out["prompt_cache_key"] = key
	}
	return out
}

func (chatGPTProtocol) MapRouting(map[string]any, string) map[string]any { return nil }

func (chatGPTProtocol) ParseChat(_ bool, r io.Reader, emit func(StreamEvent) error) error {
	finished := false
	err := readSSE(r, emit, func(payload string) (bool, error) {
		var event struct {
			Type     string          `json:"type"`
			Delta    json.RawMessage `json:"delta"`
			Error    json.RawMessage `json:"error"`
			Response struct {
				ID         string          `json:"id"`
				Model      string          `json:"model"`
				Error      json.RawMessage `json:"error"`
				Usage      *usageWire      `json:"usage"`
				Incomplete struct {
					Reason string `json:"reason"`
				} `json:"incomplete_details"`
			} `json:"response"`
		}
		if payload == "[DONE]" {
			return true, nil
		}
		if err := json.Unmarshal([]byte(payload), &event); err != nil {
			return true, emitError(emit, &UpstreamError{
				Status: 200, Type: "parse", Message: "provider stream frame could not be decoded", cause: err,
			})
		}
		text := func(kind string) error {
			var delta string
			if json.Unmarshal(event.Delta, &delta) != nil || delta == "" {
				return nil
			}
			return emit(StreamEvent{Kind: kind, Text: delta})
		}
		switch event.Type {
		case "response.output_text.delta", "response.refusal.delta":
			return false, text("text")
		case "response.reasoning_summary_text.delta", "response.reasoning_text.delta":
			return false, text("reasoning")
		case "error":
			raw := event.Error
			if len(raw) == 0 {
				raw = json.RawMessage(payload)
			}
			return true, emitError(emit, upstreamErrorFromRaw(raw))
		case "response.failed":
			return true, emitError(emit, upstreamErrorFromRaw(event.Response.Error))
		case "response.completed", "response.incomplete":
			finished = true
			if usage := event.Response.Usage.usage(); usage != nil {
				if err := emit(StreamEvent{Kind: "usage", Usage: usage}); err != nil {
					return true, err
				}
			}
			reason := "stop"
			if event.Type == "response.incomplete" {
				reason = firstNonEmpty(event.Response.Incomplete.Reason, "incomplete")
			}
			return true, emit(StreamEvent{
				Kind: "done", ResponseID: event.Response.ID, FinishReason: reason, ServedModel: event.Response.Model,
			})
		}
		return false, nil
	})
	if err == nil && !finished {
		return emitError(emit, &UpstreamError{Status: 200, Type: "read", Message: "the answer ended early"})
	}
	return err
}

func (chatGPTProtocol) ModelsPath() string { return "/models" }

// ParseModels reads the account's own catalog. OpenAI documents slug,
// display_name and visibility; the rest is what its Codex program reads from
// the same list, and may be missing.
func (chatGPTProtocol) ParseModels(body []byte) ([]Model, error) {
	var list struct {
		Models []struct {
			Slug            string    `json:"slug"`
			Visibility      string    `json:"visibility"`
			ContextWindow   flexInt   `json:"context_window"`
			InputModalities modelTags `json:"input_modalities"`
			Levels          []struct {
				Effort string `json:"effort"`
			} `json:"supported_reasoning_levels"`
		} `json:"models"`
	}
	if err := json.Unmarshal(body, &list); err != nil || list.Models == nil {
		return nil, listError("ChatGPT's answer has no list of models")
	}
	out := []Model{}
	for _, row := range list.Models {
		if row.Slug == "" || row.Visibility != "list" {
			continue
		}
		model := Model{ID: row.Slug, OwnedBy: "openai", ContextWindow: int64(row.ContextWindow), Mode: "chat", MetadataSource: "provider"}
		for _, modality := range row.InputModalities {
			model.SupportsVision = model.SupportsVision || modality == "image"
		}
		for _, known := range reasoningLevels {
			for _, level := range row.Levels {
				if level.Effort == known {
					model.ReasoningEfforts = append(model.ReasoningEfforts, known)
				}
			}
		}
		model.SupportsReasoning = len(model.ReasoningEfforts) > 0
		out = append(out, model)
	}
	return out, nil
}

func (chatGPTProtocol) UpstreamProvidersPath(string, string) (string, bool) { return "", false }

func (chatGPTProtocol) ParseProviders([]byte) ([]ProviderInfo, error) { return []ProviderInfo{}, nil }

// planLimitCode is a plan, or the share of it this app may use, that is used up.
const planLimitCode = "subscription_sharing_usage_limit_exceeded"

// PlanErrorText says in words for the user what a plan's error code means; ""
// for any other code.
func PlanErrorText(code string) string {
	switch code {
	case planLimitCode:
		return "Your ChatGPT plan, or the share of it this app may use, is used up for now. Check it at chatgpt.com/settings/usage"
	case "subscription_sharing_user_not_eligible":
		return "ChatGPT does not let this account or workspace use its plan in other apps"
	case "subscription_sharing_usage_unavailable", "subscription_sharing_user_unavailable":
		return "ChatGPT could not check your plan just now. Try again in a moment"
	case "subscription_sharing_unsupported_capability":
		return "ChatGPT plans do not take something in this request, such as an extra parameter or the model"
	case "subscription_sharing_invalid_user", "chatpass_v2_scope_not_authorized", "chatpass_v2_invalid_authorization_context":
		return "ChatGPT did not accept the sign-in. Sign in again in the API's settings"
	}
	return ""
}
