package api

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"strings"
)

const defaultKoboldPrompt = "{{system}}\n\n{{messages}}\n\nAssistant:"

type koboldProtocol struct{}

func (p *koboldProtocol) Name() string { return ProtocolKoboldCpp }

func (p *koboldProtocol) SupportsClientEndpoint() bool { return true }

func (p *koboldProtocol) ChatPath(req *Request) (string, error) {
	if req != nil && req.Stream {
		return "/api/extra/generate/stream", nil
	}
	return "/api/v1/generate", nil
}

func (p *koboldProtocol) Frame(req *Request) (map[string]any, error) {
	return map[string]any{
		"prompt": buildKoboldPrompt(req.Messages, defaultKoboldPrompt),
		"stream": req.Stream,
	}, nil
}

func (p *koboldProtocol) MapTyped(typed map[string]any) map[string]any {
	out := map[string]any{}
	for key, value := range typed {
		switch key {
		case "temperature", "top_p", "top_k", "min_p", "top_a":
			out[key] = value
		case "max_tokens", "max_completion_tokens":
			out["max_length"] = value
		case "stop":
			out["stop_sequence"] = value
		case "repetition_penalty":
			out["rep_pen"] = value
		}
	}
	return out
}

func (p *koboldProtocol) MapRouting(map[string]any) (string, any, bool) {
	return "", nil, false
}

func (p *koboldProtocol) ModelsPath() string { return "/api/v1/model" }

func (p *koboldProtocol) HealthPath() string { return "/api/v1/model" }

func (p *koboldProtocol) HealthOK(status int, body []byte) (bool, int, string) {
	if status < 200 || status >= 300 {
		return false, 0, ""
	}
	name := koboldModelName(body)
	models := 0
	if name != "" {
		models = 1
	}
	return true, models, ""
}

func (p *koboldProtocol) ParseChat(stream bool, r io.Reader, emit func(StreamEvent) error) error {
	if !stream {
		return parseKoboldResult(r, emit)
	}
	return parseKoboldStream(r, emit)
}

func parseKoboldResult(r io.Reader, emit func(StreamEvent) error) error {
	body, err := io.ReadAll(io.LimitReader(r, 16<<20))
	if err != nil {
		ue := &UpstreamError{Status: 200, Message: fmt.Sprintf("api: read kobold response: %v", err), Type: "read", cause: err}
		return emitError(emit, ue)
	}
	var envelope struct {
		ID         string `json:"id"`
		ResponseID string `json:"response_id"`
		Results    []struct {
			Text         string `json:"text"`
			FinishReason string `json:"finish_reason"`
		} `json:"results"`
		Error json.RawMessage `json:"error"`
	}
	if err := json.Unmarshal(body, &envelope); err != nil {
		ue := &UpstreamError{Status: 200, Message: fmt.Sprintf("api: decode kobold response: %v", err), Type: "parse", Body: strings.TrimSpace(string(body)), cause: err}
		return emitError(emit, ue)
	}
	if len(envelope.Error) > 0 && string(envelope.Error) != "null" {
		ue := &UpstreamError{Status: 0, Type: "kobold", Message: koboldRawError(envelope.Error)}
		return emitError(emit, ue)
	}
	if len(envelope.Results) == 0 {
		ue := &UpstreamError{Status: 200, Type: "parse", Message: "api: kobold response contained no results"}
		return emitError(emit, ue)
	}
	if text := envelope.Results[0].Text; text != "" {
		if err := emit(StreamEvent{Kind: "text", Text: text}); err != nil {
			return err
		}
	}
	if emit != nil {
		responseID := strings.TrimSpace(firstNonEmpty(envelope.ID, envelope.ResponseID))
		finishReason := strings.TrimSpace(envelope.Results[0].FinishReason)
		if err := emit(StreamEvent{Kind: "done", ResponseID: responseID, FinishReason: finishReason}); err != nil {
			return err
		}
	}
	return nil
}

func parseKoboldStream(r io.Reader, emit func(StreamEvent) error) error {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	sawFrame := false
	responseID := ""
	finishReason := ""
	var probe strings.Builder
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "event:") || strings.HasPrefix(line, ":") {
			continue
		}
		if strings.HasPrefix(line, "data:") {
			line = strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		}
		if line == "" || line == "[DONE]" {
			continue
		}
		if !strings.HasPrefix(line, "{") {
			if probe.Len() < 2048 {
				probe.WriteString(line)
				probe.WriteString(" ")
			}
			continue
		}
		var frame map[string]any
		if err := json.Unmarshal([]byte(line), &frame); err != nil {
			ue := &UpstreamError{Status: 200, Type: "parse", Message: fmt.Sprintf("api: decode kobold stream frame: %v", err), Body: line, cause: err}
			return emitError(emit, ue)
		}
		sawFrame = true
		if responseID == "" {
			for _, key := range []string{"response_id", "id"} {
				if value, ok := frame[key].(string); ok && strings.TrimSpace(value) != "" {
					responseID = strings.TrimSpace(value)
					break
				}
			}
		}
		if rawErr, ok := frame["error"]; ok && rawErr != nil {
			msg := koboldFrameError(rawErr)
			ue := &UpstreamError{Status: 200, Type: "kobold", Message: msg}
			return emitError(emit, ue)
		}
		chunk := ""
		for _, key := range []string{"token", "text", "content"} {
			if value, ok := frame[key].(string); ok && value != "" {
				chunk = value
				break
			}
		}
		if chunk != "" {
			if err := emit(StreamEvent{Kind: "text", Text: chunk}); err != nil {
				return err
			}
		}
		// Some builds send the final token and finish_reason in one frame:
		// take the token before stopping.
		if reason, ok := frame["finish_reason"]; ok && reason != nil {
			if text, ok := reason.(string); ok {
				finishReason = strings.TrimSpace(text)
			}
			break
		}
	}
	if err := scanner.Err(); err != nil {
		ue := &UpstreamError{Status: 200, Type: "read", Message: fmt.Sprintf("api: read kobold stream: %v", err), cause: err}
		return emitError(emit, ue)
	}
	if !sawFrame {
		detail := nonSSEDetail(probe.String())
		ue := &UpstreamError{Status: 200, Type: "non_sse", Code: "non_sse", Message: "api: non-SSE response" + detail, Body: strings.TrimSpace(probe.String())}
		return emitError(emit, ue)
	}
	if emit != nil {
		if err := emit(StreamEvent{Kind: "done", ResponseID: responseID, FinishReason: finishReason}); err != nil {
			return err
		}
	}
	return nil
}

func koboldRawError(raw json.RawMessage) string {
	var value any
	if err := json.Unmarshal(raw, &value); err == nil {
		return koboldFrameError(value)
	}
	return strings.TrimSpace(string(raw))
}

func koboldFrameError(value any) string {
	if obj, ok := value.(map[string]any); ok {
		for _, key := range []string{"message", "msg", "detail", "error"} {
			if text, ok := obj[key].(string); ok && strings.TrimSpace(text) != "" {
				return strings.TrimSpace(text)
			}
		}
	}
	if text := strings.TrimSpace(fmt.Sprint(value)); text != "" {
		return text
	}
	return "unspecified"
}

func (p *koboldProtocol) ParseModels(body []byte) ([]Model, error) {
	var envelope struct {
		Result string `json:"result"`
		Model  string `json:"model"`
	}
	if err := json.Unmarshal(body, &envelope); err != nil {
		text := strings.TrimSpace(string(body))
		if text == "" {
			return nil, fmt.Errorf("api: kobold returned an empty model response")
		}
		return []Model{{ID: text, MetadataSource: "provider"}}, nil
	}
	name := strings.TrimSpace(envelope.Model)
	if name == "" {
		name = strings.TrimSpace(envelope.Result)
	}
	if name == "" {
		return []Model{}, nil
	}
	return []Model{{ID: name, MetadataSource: "provider"}}, nil
}

func (p *koboldProtocol) UpstreamProvidersPath(string, string) (string, bool) {
	return "", false
}

func (p *koboldProtocol) ParseProviders([]byte) ([]ProviderInfo, error) {
	return []ProviderInfo{}, nil
}

func buildKoboldPrompt(msgs []Message, template string) string {
	if strings.TrimSpace(template) == "" {
		template = defaultKoboldPrompt
	}
	var system, body []string
	for _, msg := range msgs {
		content := strings.TrimRight(msg.Content, "\n")
		if strings.TrimSpace(content) == "" {
			continue
		}
		switch strings.ToLower(msg.Role) {
		case "system":
			system = append(system, content)
		case "assistant":
			body = append(body, "Assistant: "+content)
		case "user":
			body = append(body, "User: "+content)
		default:
			body = append(body, msg.Role+": "+content)
		}
	}
	prompt := strings.ReplaceAll(template, "{{system}}", strings.Join(system, "\n\n"))
	prompt = strings.ReplaceAll(prompt, "{{messages}}", strings.Join(body, "\n\n"))
	return strings.TrimSpace(prompt)
}

func koboldModelName(body []byte) string {
	var envelope struct {
		Result string `json:"result"`
		Model  string `json:"model"`
	}
	if err := json.Unmarshal(body, &envelope); err != nil {
		return strings.TrimSpace(string(body))
	}
	name := strings.TrimSpace(envelope.Model)
	if name == "" {
		name = strings.TrimSpace(envelope.Result)
	}
	return name
}
