package api

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/url"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

type openAIKind struct {
	name       string
	chatPath   string
	imagesPath string
	speechPath string
	voicesPath string
	modelsPath string
	// embeddingsPath is empty where the provider has no embeddings.
	embeddingsPath      string
	embeddingModelsPath string
	// Lists that leave out other models have one of their own per connection type.
	imageModelsPath  string
	speechModelsPath string
	providerCatalog  string // "" | openrouter | nanogpt

	// editsPath is where a picture with references is asked for, when it is not
	// imagesPath; maxReferences is for a model the list says nothing about.
	editsPath     string
	maxReferences int
}

var (
	openAIOpenAI = openAIKind{
		name:       ProtocolOpenAI,
		chatPath:   "/chat/completions",
		imagesPath: "/images/generations",
		editsPath:  "/images/edits",
		// The most the edits address takes.
		maxReferences: 16,
		speechPath:    "/audio/speech",
		voicesPath:    "/audio/voices",
		modelsPath:    "/models",

		embeddingsPath: "/embeddings",
	}
	openAIOpenRouter = openAIKind{
		name:           ProtocolOpenRouter,
		chatPath:       "/chat/completions",
		imagesPath:     "/images/generations",
		speechPath:     "/audio/speech",
		modelsPath:     "/models",
		embeddingsPath: "/embeddings",

		embeddingModelsPath: "/embeddings/models",
		imageModelsPath:     "/images/models",
		maxReferences:       1,
		speechModelsPath:    "/models?output_modalities=speech",
		providerCatalog:     ProtocolOpenRouter,
	}
	openAINanoGPT = openAIKind{
		name:             ProtocolNanoGPT,
		chatPath:         "/api/v1/chat/completions",
		imagesPath:       "/api/v1/images/generations",
		speechPath:       "/api/v1/audio/speech",
		embeddingsPath:   "/api/v1/embeddings",
		modelsPath:       "/api/v1/models?detailed=true",
		imageModelsPath:  "/api/v1/image-models",
		maxReferences:    1,
		speechModelsPath: "/api/v1/audio-models?type=tts",
		providerCatalog:  ProtocolNanoGPT,
	}
)

type openAIProtocol struct {
	kind openAIKind
}

func (p *openAIProtocol) Name() string { return p.kind.name }

// FixedBasePath is where OpenAI-compatible programs keep the API when only a
// host and port are given.
func (p *openAIProtocol) FixedBasePath() string {
	if p.kind.name == ProtocolOpenAI {
		return "/v1"
	}
	return ""
}

func (p *openAIProtocol) ChatPath(req *Request) (string, error) {
	return p.kind.chatPath, nil
}

// MaxReferences implements ReferenceProtocol.
func (p *openAIProtocol) MaxReferences() int { return p.kind.maxReferences }

// frameReferences puts reference pictures where each provider looks for them.
func (p *openAIProtocol) frameReferences(body map[string]any, refs []ImageReference) {
	if len(refs) == 0 {
		return
	}
	urls := make([]string, len(refs))
	parts := make([]map[string]any, len(refs))
	for i, ref := range refs {
		urls[i] = ref.DataURL()
		parts[i] = map[string]any{"image_url": urls[i]}
		if p.kind.name == ProtocolOpenRouter {
			parts[i] = map[string]any{"type": "image_url", "image_url": map[string]any{"url": urls[i]}}
		}
	}
	switch {
	case p.kind.name == ProtocolOpenRouter:
		body["input_references"] = parts
	case p.kind.name != ProtocolNanoGPT:
		body["images"] = parts
	case len(urls) == 1:
		body["imageDataUrl"] = urls[0]
	default:
		body["imageDataUrls"] = urls
	}
}

// ImagePath returns the OpenAI-style images generation endpoint path.
func (p *openAIProtocol) ImagePath(req *Request) (string, error) {
	if len(req.References) > 0 && p.kind.editsPath != "" {
		return p.kind.editsPath, nil
	}
	return p.kind.imagesPath, nil
}

func (p *openAIProtocol) Frame(req *Request) (map[string]any, error) {
	if req != nil && (req.Kind == "speech" || strings.EqualFold(strings.TrimSpace(req.Kind), "images")) {
		body := map[string]any{"model": req.Model}
		p.frameReferences(body, req.References)
		return body, nil
	}
	messages := req.Messages
	if messages == nil {
		messages = []Message{}
	}
	body := map[string]any{
		"model":    req.Model,
		"messages": p.frameMessages(messages, req.CacheControl),
		"stream":   req.Stream,
	}
	if req.Stream && !req.NoStreamOptions {
		body["stream_options"] = map[string]any{"include_usage": true}
	}
	return body, nil
}

func (p *openAIProtocol) MapTyped(typed map[string]any) map[string]any {
	out := make(map[string]any, len(typed))
	for k, v := range typed {
		out[k] = v
	}
	if p.kind.name == ProtocolNanoGPT {
		for ours, theirs := range map[string]string{"steps": "num_inference_steps", "cfg_scale": "guidance_scale"} {
			if value, ok := out[ours]; ok {
				delete(out, ours)
				out[theirs] = value
			}
		}
	}
	return out
}

// MapRouting implements Protocol for the routers. Which upstream providers may
// answer goes into their provider object. Staying on the one that answered:
//   - OpenRouter does it by itself once it sees a cache hit; session_id makes it
//     do so from the first reply. Off sends neither that nor the
//     prompt_cache_key it uses in its place.
//   - NanoGPT only prefers the last one. caching keeps a conversation on it, and
//     stickyprovider says whether it fails or moves on when that one is down.
//     A provider named by the user goes first: there is nothing left to hold.
func (p *openAIProtocol) MapRouting(routing map[string]any, session string) map[string]any {
	if p.kind.providerCatalog == "" {
		return nil
	}
	providers := make(map[string]any, len(routing))
	for key, value := range routing {
		switch key {
		case "sticky":
		case "allow":
			providers["only"] = value
		default:
			providers[key] = value
		}
	}
	sticky, told := routing["sticky"].(bool)
	out := map[string]any{}
	switch p.kind.providerCatalog {
	case ProtocolOpenRouter:
		if told && !sticky {
			out["prompt_cache_key"] = nil
		} else if session != "" {
			out["session_id"] = session
		}
	case ProtocolNanoGPT:
		if sticky && providers["only"] == nil && providers["order"] == nil {
			fallbacks, _ := providers["allow_fallbacks"].(bool)
			delete(providers, "allow_fallbacks")
			out["caching"] = true
			out["stickyprovider"] = !fallbacks
		}
	}
	if len(providers) > 0 {
		out["provider"] = providers
	}
	return out
}

func (p *openAIProtocol) ModelsPath() string { return p.kind.modelsPath }

// TypedModelsPath implements TypedModelsProtocol.
func (p *openAIProtocol) TypedModelsPath(connectionType string) string {
	switch connectionType {
	case "image":
		return p.kind.imageModelsPath
	case "tts":
		return p.kind.speechModelsPath
	case "embedding":
		return p.kind.embeddingModelsPath
	}
	return ""
}

func (p *openAIProtocol) ParseChat(stream bool, r io.Reader, emit func(StreamEvent) error) error {
	if stream {
		return p.parseStream(r, emit)
	}
	return p.parseNonStream(r, emit)
}

// contentWire is the text of a message: a string, or from Mistral's reasoning
// models a list of text and thinking parts.
type contentWire struct{ Text, Thinking string }

func (c *contentWire) UnmarshalJSON(raw []byte) error {
	if len(raw) == 0 || raw[0] != '[' {
		return json.Unmarshal(raw, &c.Text)
	}
	var parts []struct {
		Text     string      `json:"text"`
		Thinking contentWire `json:"thinking"`
	}
	if err := json.Unmarshal(raw, &parts); err != nil {
		return err
	}
	for _, part := range parts {
		c.Text += part.Text
		c.Thinking += part.Thinking.Text
	}
	return nil
}

func (p *openAIProtocol) parseNonStream(r io.Reader, emit func(StreamEvent) error) error {
	var out struct {
		ID         string `json:"id"`
		ResponseID string `json:"response_id"`
		Model      string `json:"model"`
		Provider   any    `json:"provider"`
		Response   *struct {
			ID string `json:"id"`
		} `json:"response"`
		Error   json.RawMessage `json:"error"`
		Choices []struct {
			Message struct {
				Content          contentWire     `json:"content"`
				ReasoningContent string          `json:"reasoning_content"`
				Reasoning        string          `json:"reasoning"`
				Thinking         string          `json:"thinking"`
				ToolCalls        json.RawMessage `json:"tool_calls"`
				FunctionCall     json.RawMessage `json:"function_call"`
				Annotations      annotationsWire `json:"annotations"`
			} `json:"message"`
			FinishReason string `json:"finish_reason"`
		} `json:"choices"`
		Usage *usageWire `json:"usage"`
	}
	dec := json.NewDecoder(r)
	if err := dec.Decode(&out); err != nil {
		ue := decodeFailure(err)
		return emitError(emit, ue)
	}
	if len(out.Error) > 0 && string(out.Error) != "null" {
		ue := upstreamErrorFromRaw(out.Error)
		ue.Status = 0
		return emitError(emit, ue)
	}
	if len(out.Choices) > 0 {
		choice := out.Choices[0]
		if IsUnsupportedFinishReason(choice.FinishReason) ||
			HasNonEmptyRaw(choice.Message.ToolCalls) || HasNonEmptyRaw(choice.Message.FunctionCall) {
			return emitError(emit, UnsupportedToolCallsError())
		}
	}
	if usage := out.Usage.usage(); usage != nil {
		if err := emit(StreamEvent{Kind: "usage", Usage: usage}); err != nil {
			return err
		}
	}
	finishReason := ""
	if len(out.Choices) > 0 {
		finishReason = strings.TrimSpace(out.Choices[0].FinishReason)
		msg := out.Choices[0].Message
		if reasoning := firstNonEmpty(msg.ReasoningContent, msg.Reasoning, msg.Thinking, msg.Content.Thinking); reasoning != "" {
			if err := emit(StreamEvent{Kind: "reasoning", Text: reasoning}); err != nil {
				return err
			}
		}
		if msg.Content.Text != "" {
			if err := emit(StreamEvent{Kind: "text", Text: msg.Content.Text}); err != nil {
				return err
			}
		}
		if ev, ok := citationEvent(msg.Annotations); ok {
			if err := emit(ev); err != nil {
				return err
			}
		}
	}
	responseID := responseIDFrom(out.ID, out.ResponseID, out.Response)
	if emit != nil {
		if err := emit(StreamEvent{Kind: "done", ResponseID: responseID, FinishReason: finishReason,
			ServedModel: out.Model, ServedProvider: stringOnly(out.Provider)}); err != nil {
			return err
		}
	}
	return nil
}

func responseIDFrom(id, responseID string, nested *struct {
	ID string `json:"id"`
}) string {
	nestedID := ""
	if nested != nil {
		nestedID = nested.ID
	}
	return strings.TrimSpace(firstNonEmpty(id, responseID, nestedID))
}

func (p *openAIProtocol) parseStream(r io.Reader, emit func(StreamEvent) error) error {
	done := false
	responseID := ""
	finishReason := ""
	servedModel, servedProvider := "", ""

	dispatch := func(payload string) error {
		payload = strings.TrimSpace(payload)
		if payload == "" {
			return nil
		}
		if payload == "[DONE]" {
			done = true
			return nil
		}
		var chunk struct {
			ID         string `json:"id"`
			ResponseID string `json:"response_id"`
			Model      string `json:"model"`
			Provider   any    `json:"provider"`
			Response   *struct {
				ID string `json:"id"`
			} `json:"response"`
			Error   json.RawMessage `json:"error"`
			Choices []struct {
				Delta struct {
					Content          contentWire     `json:"content"`
					ReasoningContent string          `json:"reasoning_content"`
					Reasoning        string          `json:"reasoning"`
					Thinking         string          `json:"thinking"`
					ToolCalls        json.RawMessage `json:"tool_calls"`
					FunctionCall     json.RawMessage `json:"function_call"`
					Annotations      annotationsWire `json:"annotations"`
				} `json:"delta"`
				FinishReason string `json:"finish_reason"`
			} `json:"choices"`
			Usage *usageWire `json:"usage"`
		}
		if err := json.Unmarshal([]byte(payload), &chunk); err != nil {
			ue := &UpstreamError{
				Status:  200,
				Type:    "parse",
				Message: "provider stream frame could not be decoded",
				cause:   err,
			}
			return emitError(emit, ue)
		}
		if len(chunk.Error) > 0 && string(chunk.Error) != "null" {
			return emitError(emit, upstreamErrorFromRaw(chunk.Error))
		}
		if responseID == "" {
			responseID = responseIDFrom(chunk.ID, chunk.ResponseID, chunk.Response)
		}
		if chunk.Model != "" {
			servedModel = chunk.Model
		}
		if name := stringOnly(chunk.Provider); name != "" {
			servedProvider = name
		}
		if usage := chunk.Usage.usage(); usage != nil {
			if err := emit(StreamEvent{Kind: "usage", Usage: usage}); err != nil {
				return err
			}
		}
		if len(chunk.Choices) == 0 {
			return nil
		}
		if IsUnsupportedFinishReason(chunk.Choices[0].FinishReason) ||
			HasNonEmptyRaw(chunk.Choices[0].Delta.ToolCalls) ||
			HasNonEmptyRaw(chunk.Choices[0].Delta.FunctionCall) {
			return emitError(emit, UnsupportedToolCallsError())
		}
		if reason := strings.TrimSpace(chunk.Choices[0].FinishReason); reason != "" {
			finishReason = reason
		}
		delta := chunk.Choices[0].Delta
		if reasoning := firstNonEmpty(delta.ReasoningContent, delta.Reasoning, delta.Thinking, delta.Content.Thinking); reasoning != "" {
			if err := emit(StreamEvent{Kind: "reasoning", Text: reasoning}); err != nil {
				return err
			}
		}
		if delta.Content.Text != "" {
			if err := emit(StreamEvent{Kind: "text", Text: delta.Content.Text}); err != nil {
				return err
			}
		}
		if ev, ok := citationEvent(delta.Annotations); ok {
			if err := emit(ev); err != nil {
				return err
			}
		}
		return nil
	}

	if err := readSSE(r, emit, func(payload string) (bool, error) {
		err := dispatch(payload)
		return done, err
	}); err != nil {
		return err
	}
	if IsUnsupportedFinishReason(finishReason) {
		return emitError(emit, UnsupportedToolCallsError())
	}
	if emit != nil {
		if err := emit(StreamEvent{Kind: "done", ResponseID: responseID, FinishReason: finishReason, ServedModel: servedModel, ServedProvider: servedProvider}); err != nil {
			return err
		}
	}
	return nil
}

// ParseModels accepts the OpenAI envelope {"data":[...]} and a bare array.
// Malformed 2xx bodies fail with the reason instead of yielding an empty
// catalog; one odd entry does not cost the others.
func (p *openAIProtocol) ParseModels(body []byte) ([]Model, error) {
	list := bytes.TrimSpace(body)
	if len(list) == 0 {
		return nil, listError("The provider sent an empty answer instead of a model list")
	}
	if !json.Valid(list) {
		if list[0] == '{' || list[0] == '[' {
			return nil, listError("The provider's model list is incomplete or damaged")
		}
		return nil, listError("The provider sent something other than a model list, such as a web page. Check the API address")
	}
	if list[0] == '{' {
		var envelope struct {
			Data json.RawMessage `json:"data"`
		}
		_ = json.Unmarshal(list, &envelope)
		envelope.Data = bytes.TrimSpace(envelope.Data)
		if len(envelope.Data) == 0 || envelope.Data[0] != '[' {
			err := listError("The provider's answer has no list of models. Check the API address")
			err.providerText = providerErrorText(list)
			return nil, err
		}
		list = envelope.Data
	}
	var entries []json.RawMessage
	if err := json.Unmarshal(list, &entries); err != nil {
		return nil, listError("The provider's answer has no list of models. Check the API address")
	}
	rows := make([]providerModel, 0, len(entries))
	for _, entry := range entries {
		var row providerModel
		if json.Unmarshal(entry, &row) != nil {
			// Something in it has an unexpected shape: its name is enough to use it.
			var named struct {
				ID string `json:"id"`
			}
			if json.Unmarshal(entry, &named) != nil {
				continue
			}
			row = providerModel{ID: named.ID}
		}
		rows = append(rows, row)
	}
	models := sortedModels(modelsFromProvider(rows))
	if len(entries) > 0 && len(models) == 0 {
		return nil, listError("The provider's model list has no model names in it")
	}
	return models, nil
}

func (p *openAIProtocol) UpstreamProvidersPath(baseURL, model string) (string, bool) {
	switch p.kind.providerCatalog {
	case ProtocolOpenRouter:
		// The providers that serve one model, with their prices.
		author, slug, ok := strings.Cut(strings.TrimSpace(model), "/")
		if !ok || author == "" || slug == "" {
			return "", true
		}
		path := "/models/" + url.PathEscape(author) + "/" + url.PathEscape(slug) + "/endpoints"
		if u, err := url.Parse(strings.TrimSpace(baseURL)); err != nil || strings.Trim(u.Path, "/") == "" {
			path = "/api/v1" + path
		}
		return path, true
	case ProtocolNanoGPT:
		model = strings.TrimSpace(model)
		if model == "" {
			return "", true
		}
		path := "/api/models/" + url.PathEscape(model) + "/providers"
		if u, err := url.Parse(strings.TrimSpace(baseURL)); err == nil && u.Scheme != "" && u.Host != "" {
			return u.Scheme + "://" + u.Host + path, true
		}
		return path, true
	default:
		return "", false
	}
}

// ParseProviders decodes the protocol-owned upstream provider catalog.
// Malformed bodies fail parse instead of silently returning empty providers.
func (p *openAIProtocol) ParseProviders(body []byte) ([]ProviderInfo, error) {
	switch p.kind.providerCatalog {
	case ProtocolOpenRouter:
		var envelope struct {
			Data struct {
				Endpoints []struct {
					Provider      string  `json:"provider_name"`
					Tag           string  `json:"tag"` // e.g. deepinfra/fp4: what provider.only takes
					ContextLength flexInt `json:"context_length"`
					Pricing       struct {
						Prompt     flexFloat `json:"prompt"`
						Completion flexFloat `json:"completion"`
						CacheRead  flexFloat `json:"input_cache_read"`
					} `json:"pricing"`
					ImplicitCaching *bool `json:"supports_implicit_caching"`
				} `json:"endpoints"`
			} `json:"data"`
		}
		if err := json.Unmarshal(body, &envelope); err != nil {
			return nil, fmt.Errorf("api: decode providers: %w", err)
		}
		out := make([]ProviderInfo, 0, len(envelope.Data.Endpoints))
		for _, row := range envelope.Data.Endpoints {
			id := strings.TrimSpace(row.Tag)
			if id == "" {
				continue
			}
			_, variant, _ := strings.Cut(id, "/")
			// A provider that caches only marked prompts tells it by its price.
			promptCache := row.ImplicitCaching
			if row.Pricing.CacheRead > 0 {
				yes := true
				promptCache = &yes
			}
			out = append(out, ProviderInfo{
				ID: id, Name: strings.TrimSpace(row.Provider), Description: variant,
				ContextWindow:        int64(row.ContextLength),
				InputCostPerMillion:  costPerMillion(row.Pricing.Prompt, 1_000_000),
				OutputCostPerMillion: costPerMillion(row.Pricing.Completion, 1_000_000),

				PromptCache:               promptCache,
				CachedInputCostPerMillion: costPerMillion(row.Pricing.CacheRead, 1_000_000),
			})
		}
		return out, nil
	case ProtocolNanoGPT:
		var envelope struct {
			SupportsProviderSelection *bool `json:"supportsProviderSelection"`
			Providers                 []struct {
				Provider     string `json:"provider"`
				DisplayName  string `json:"displayName"`
				Quantization string `json:"quantization"`
				Available    *bool  `json:"available"`
				Pricing      struct {
					Input     flexFloat `json:"inputPer1kTokens"`
					Output    flexFloat `json:"outputPer1kTokens"`
					CacheRead flexFloat `json:"cacheReadInputPer1kTokens"`
				} `json:"pricing"`
				MaxInputTokens flexInt `json:"maxInputTokens"`
				PromptCaching  *bool   `json:"supportsPromptCaching"`
				Features       struct {
					PromptCaching *bool `json:"promptCaching"`
				} `json:"features"`
			} `json:"providers"`
		}
		if err := json.Unmarshal(body, &envelope); err != nil {
			return nil, fmt.Errorf("api: decode providers: %w", err)
		}
		if envelope.SupportsProviderSelection != nil && !*envelope.SupportsProviderSelection {
			return []ProviderInfo{}, nil
		}
		out := make([]ProviderInfo, 0, len(envelope.Providers))
		for _, row := range envelope.Providers {
			id := strings.TrimSpace(row.Provider)
			if id == "" {
				continue
			}
			info := ProviderInfo{
				ID: id, Name: strings.TrimSpace(row.DisplayName), Available: row.Available,
				InputCostPerMillion:  costPerMillion(row.Pricing.Input, 1000),
				OutputCostPerMillion: costPerMillion(row.Pricing.Output, 1000),
				ContextWindow:        int64(row.MaxInputTokens),
				PromptCache:          row.PromptCaching,
			}
			if info.PromptCache == nil {
				info.PromptCache = row.Features.PromptCaching
			}
			// NanoGPT may list a cached price for a provider without a cache.
			if info.PromptCache == nil || *info.PromptCache {
				info.CachedInputCostPerMillion = costPerMillion(row.Pricing.CacheRead, 1000)
			}
			if info.Name == "" {
				info.Name = id
			}
			if !strings.EqualFold(row.Quantization, "unknown") {
				info.Description = strings.TrimSpace(row.Quantization)
			}
			out = append(out, info)
		}
		return out, nil
	default:
		return []ProviderInfo{}, nil
	}
}

// upstreamErrorFromRaw parses an in-band JSON error value into a typed upstream
// error.
func upstreamErrorFromRaw(raw json.RawMessage) *UpstreamError {
	wire := &streamErrorWire{}
	if err := json.Unmarshal(raw, wire); err != nil {
		wire = &streamErrorWire{}
	}
	ue := wire.upstreamError()
	ue.providerText = providerErrorText(raw)
	return ue
}

type imageDataWire struct {
	B64JSON       string `json:"b64_json"`
	URL           string `json:"url"`
	MimeType      string `json:"mime_type"`
	MediaType     string `json:"media_type"`
	RevisedPrompt string `json:"revised_prompt"`
}

func (w imageDataWire) empty() bool {
	return strings.TrimSpace(w.B64JSON) == "" && strings.TrimSpace(w.URL) == ""
}

func (w imageDataWire) imageData() ImageData {
	return ImageData{
		B64JSON:       strings.TrimSpace(w.B64JSON),
		URL:           strings.TrimSpace(w.URL),
		MimeType:      strings.TrimSpace(firstNonEmpty(w.MimeType, w.MediaType)),
		RevisedPrompt: strings.TrimSpace(w.RevisedPrompt),
	}
}

func emptyImagesError() *UpstreamError {
	return &UpstreamError{
		Status:  200,
		Type:    "parse",
		Message: "api: provider returned no images",
	}
}

// ParseImages parses an OpenAI-style images response envelope
// {"data":[{"b64_json","url","revised_prompt"}]}.
func (p *openAIProtocol) ParseImages(body []byte) (*ImageResult, error) {
	var envelope struct {
		ID         string `json:"id"`
		ResponseID string `json:"response_id"`
		Response   *struct {
			ID string `json:"id"`
		} `json:"response"`
		Error json.RawMessage `json:"error"`
		Data  []imageDataWire `json:"data"`
		Usage *usageWire      `json:"usage"`
		// NanoGPT: the dollars it billed, beside the usage.
		Cost usageCost `json:"cost"`
	}
	if err := json.Unmarshal(body, &envelope); err != nil {
		return nil, &UpstreamError{
			Status:  200,
			Type:    "parse",
			Message: "provider image response could not be decoded",
			cause:   err,
		}
	}
	if len(envelope.Error) > 0 && string(envelope.Error) != "null" {
		ue := upstreamErrorFromRaw(envelope.Error)
		ue.Status = 0
		return nil, ue
	}
	result := &ImageResult{
		Images:     make([]ImageData, 0, len(envelope.Data)),
		Usage:      envelope.Usage.usage(),
		ResponseID: responseIDFrom(envelope.ID, envelope.ResponseID, envelope.Response),
	}
	if p.kind.name == ProtocolNanoGPT && envelope.Cost.usd != nil {
		if result.Usage == nil {
			result.Usage = &Usage{}
		}
		result.Usage.CostUSD = envelope.Cost.usd
	}
	for _, wire := range envelope.Data {
		if wire.empty() {
			continue
		}
		result.Images = append(result.Images, wire.imageData())
	}
	if len(result.Images) == 0 {
		return nil, emptyImagesError()
	}
	return result, nil
}

type chatImageWire struct {
	ImageURL struct {
		URL string `json:"url"`
	} `json:"image_url"`
	URL           string `json:"url"`
	B64JSON       string `json:"b64_json"`
	MimeType      string `json:"mime_type"`
	RevisedPrompt string `json:"revised_prompt"`
}

func (w chatImageWire) imageData() (ImageData, bool) {
	mime := strings.TrimSpace(w.MimeType)
	revised := strings.TrimSpace(w.RevisedPrompt)
	if url := strings.TrimSpace(firstNonEmpty(w.ImageURL.URL, w.URL)); url != "" {
		return ImageData{URL: url, MimeType: mime, RevisedPrompt: revised}, true
	}
	if b64 := strings.TrimSpace(w.B64JSON); b64 != "" {
		return ImageData{B64JSON: b64, MimeType: mime, RevisedPrompt: revised}, true
	}
	return ImageData{}, false
}

type chatImagePart struct {
	Type     string `json:"type"`
	Text     string `json:"text"`
	ImageURL struct {
		URL string `json:"url"`
	} `json:"image_url"`
	InlineData struct {
		MIMEType string `json:"mime_type"`
		Data     string `json:"data"`
	} `json:"inline_data"`
}

func chatImagesFromContent(raw json.RawMessage) []ImageData {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || string(trimmed) == "null" {
		return nil
	}
	var text string
	if err := json.Unmarshal(trimmed, &text); err == nil {
		text = strings.TrimSpace(text)
		if strings.HasPrefix(strings.ToLower(text), "data:image/") {
			return []ImageData{{URL: text}}
		}
		return nil
	}
	var parts []chatImagePart
	if err := json.Unmarshal(trimmed, &parts); err != nil {
		return nil
	}
	out := make([]ImageData, 0, len(parts))
	for _, part := range parts {
		if url := strings.TrimSpace(part.ImageURL.URL); url != "" {
			out = append(out, ImageData{URL: url})
			continue
		}
		if data := strings.TrimSpace(part.InlineData.Data); data != "" {
			out = append(out, ImageData{
				B64JSON:  data,
				MimeType: strings.TrimSpace(part.InlineData.MIMEType),
			})
		}
	}
	return out
}

// ParseChatImages parses image payloads from a native chat-completions
// response: message images, content image parts/inline data, a bare data URL
// string content, and the legacy data[] b64_json/url fallback.
func (p *openAIProtocol) ParseChatImages(body []byte) (*ImageResult, error) {
	var envelope struct {
		ID         string `json:"id"`
		ResponseID string `json:"response_id"`
		Response   *struct {
			ID string `json:"id"`
		} `json:"response"`
		Error   json.RawMessage `json:"error"`
		Choices []struct {
			Message struct {
				Content json.RawMessage `json:"content"`
				Images  []chatImageWire `json:"images"`
			} `json:"message"`
		} `json:"choices"`
		Data  []imageDataWire `json:"data"`
		Usage *usageWire      `json:"usage"`
	}
	if err := json.Unmarshal(body, &envelope); err != nil {
		return nil, &UpstreamError{
			Status:  200,
			Type:    "parse",
			Message: "provider chat image response could not be decoded",
			cause:   err,
		}
	}
	if len(envelope.Error) > 0 && string(envelope.Error) != "null" {
		ue := upstreamErrorFromRaw(envelope.Error)
		ue.Status = 0
		return nil, ue
	}
	result := &ImageResult{
		Usage:      envelope.Usage.usage(),
		ResponseID: responseIDFrom(envelope.ID, envelope.ResponseID, envelope.Response),
	}
	if len(envelope.Choices) > 0 {
		message := envelope.Choices[0].Message
		for _, wire := range message.Images {
			if data, ok := wire.imageData(); ok {
				result.Images = append(result.Images, data)
			}
		}
		result.Images = append(result.Images, chatImagesFromContent(message.Content)...)
	}
	if len(result.Images) == 0 {
		for _, wire := range envelope.Data {
			if wire.empty() {
				continue
			}
			result.Images = append(result.Images, wire.imageData())
		}
	}
	if len(result.Images) == 0 {
		return nil, emptyImagesError()
	}
	return result, nil
}

// providerModel is the superset of OpenAI-compatible model rows.
type providerModel struct {
	ID              string  `json:"id"`
	OwnedBy         string  `json:"owned_by"`
	ContextLength   flexInt `json:"context_length"`
	ContextWindow   flexInt `json:"context_window"`   // DeepSeek
	MaxInputTokens  flexInt `json:"max_input_tokens"` // Anthropic
	ContextSize     flexInt `json:"context_size"`     // Novita
	MaxOutputTokens flexInt `json:"max_output_tokens"`
	// Groq, then LLM Gateway.
	MaxCompletionTokens flexInt `json:"max_completion_tokens"`
	MaxOutput           flexInt `json:"max_output"`
	// xAI and Novita: ten-thousandths of a dollar per million tokens.
	XAIInput     flexFloat `json:"prompt_text_token_price"`
	XAICached    flexFloat `json:"cached_prompt_text_token_price"`
	XAIOutput    flexFloat `json:"completion_text_token_price"`
	NovitaInput  flexFloat `json:"input_token_price_per_m"`
	NovitaOutput flexFloat `json:"output_token_price_per_m"`
	// Moonshot.
	SupportsImageIn   flexBool `json:"supports_image_in"`
	SupportsReasoning flexBool `json:"supports_reasoning"`
	// Novita and Mancer.
	InputModalities  modelTags `json:"input_modalities"`
	OutputModalities modelTags `json:"output_modalities"`
	Features         modelTags `json:"features"`
	Limits           struct {  // Mancer
		Context    flexInt `json:"context"`
		Completion flexInt `json:"completion"`
	} `json:"limits"`
	// DeepInfra: dollars per million tokens.
	Metadata struct {
		ContextLength flexInt   `json:"context_length"`
		Tags          modelTags `json:"tags"`
		Pricing       struct {
			Input     flexFloat `json:"input_tokens"`
			Output    flexFloat `json:"output_tokens"`
			CacheRead flexFloat `json:"cache_read_tokens"`
		} `json:"pricing"`
	} `json:"metadata"`
	TopProvider struct {
		MaxCompletionTokens flexInt `json:"max_completion_tokens"`
	} `json:"top_provider"`
	Pricing struct {
		Prompt     flexFloat `json:"prompt"`
		Completion flexFloat `json:"completion"`
		CacheRead  flexFloat `json:"input_cache_read"`
		Unit       string    `json:"unit"`
		// NanoGPT: per thousand tokens whatever the unit of the others.
		CacheReadPer1k flexFloat `json:"cacheReadInputPer1kTokens"`
		// Cache writes: OpenRouter's names, then NanoGPT's.
		CacheWrite        flexFloat `json:"input_cache_write"`
		CacheWrite1h      flexFloat `json:"input_cache_write_1h"`
		CacheWritePer1k   flexFloat `json:"cacheWriteInputPer1kTokens"`
		CacheWrite1hPer1k flexFloat `json:"cacheWriteInputPer1kTokens1h"`
		// NanoGPT's prices of music.
		PerGeneration flexFloat `json:"per_generation"`
		PerSecond     flexFloat `json:"per_second"`
		PerInterval   flexFloat `json:"per_billing_interval"`
		Interval      flexFloat `json:"billing_interval_seconds"`
		Minimum       flexFloat `json:"minimum"`
	} `json:"pricing"`
	// Chutes: dollars per million tokens; its pricing object names no unit.
	Price struct {
		Input     usdPrice `json:"input"`
		Output    usdPrice `json:"output"`
		CacheRead usdPrice `json:"input_cache_read"`
	} `json:"price"`
	// NanoGPT.
	Subscription struct {
		Included             *bool     `json:"included"`
		InputTokenMultiplier flexFloat `json:"inputTokenMultiplier"`
	} `json:"subscription"`
	Capabilities struct {
		Vision    flexBool `json:"vision"`
		Reasoning flexBool `json:"reasoning"`
		Speech    flexBool `json:"text_to_speech"`
		// NanoGPT.
		PDFUpload    *flexBool `json:"pdf_upload"`
		ImageToImage flexBool  `json:"image_to_image"`
	} `json:"capabilities"`
	SupportedParameters modelParameters `json:"supported_parameters"`
	// OpenRouter and NanoGPT; raw, as the shape differs between providers.
	Reasoning        json.RawMessage `json:"reasoning"`
	ReasoningEfforts json.RawMessage `json:"reasoning_efforts"`
	// SamplingParameters is NanoGPT's word on how complete its list is.
	SamplingParameters json.RawMessage `json:"sampling_parameters"`
	// OpenRouter and NanoGPT; raw, for one that gives no plain text here.
	ExpirationDate json.RawMessage `json:"expiration_date"`
	RetirementDate json.RawMessage `json:"retirement_date"`
	// OpenCode's shape: limits, prices per million tokens, and modalities.
	Limit struct {
		Context flexInt `json:"context"`
		Output  flexInt `json:"output"`
	} `json:"limit"`
	Cost struct {
		Text struct {
			Input struct {
				Price flexFloat `json:"price"`
				Cache struct {
					Read flexFloat `json:"read"`
				} `json:"cache"`
			} `json:"input"`
			Output struct {
				Price flexFloat `json:"price"`
			} `json:"output"`
		} `json:"text"`
	} `json:"cost"`
	Modalities struct {
		Input  []string `json:"input"`
		Output []string `json:"output"`
	} `json:"modalities"`
	Architecture architecture `json:"architecture"`
	Category     string       `json:"category"`
}

// architecture is what goes in and out of a model. Mancer names the model's
// family there instead, which must not cost the whole list its details.
type architecture struct {
	InputModalities  []string `json:"input_modalities"`
	OutputModalities []string `json:"output_modalities"`
}

func (a *architecture) UnmarshalJSON(raw []byte) error {
	type plain architecture
	var out plain
	if json.Unmarshal(raw, &out) == nil {
		*a = architecture(out)
	}
	return nil
}

// modelParameters is what a list says a model can be set to: names, or for
// image models an object with their limits.
type modelParameters struct {
	names []string
	// limits is whether it was an object, and references the most reference
	// pictures it states (0 = states none).
	limits     bool
	references int
	// sizes and aspects are the picture sizes and shapes it takes by name.
	sizes, aspects []string
}

func (p *modelParameters) UnmarshalJSON(raw []byte) error {
	var stated struct {
		// OpenRouter, then NanoGPT.
		InputReferences struct {
			Max flexInt `json:"max"`
		} `json:"input_references"`
		MaxInputImages flexInt `json:"max_input_images"`
		// OpenRouter names a size in pixels only where the model takes one.
		Resolution  listedValues    `json:"resolution"`
		Size        json.RawMessage `json:"size"`
		Resolutions listedValues    `json:"resolutions"`
		AspectRatio listedValues    `json:"aspect_ratio"`
	}
	if json.Unmarshal(raw, &p.names) == nil {
		return nil
	}
	p.names = nil
	if json.Unmarshal(raw, &stated) == nil {
		p.limits = true
		p.references = int(max(stated.InputReferences.Max, stated.MaxInputImages))
		p.sizes, p.aspects = stated.Resolutions, stated.AspectRatio
		if len(p.sizes) == 0 && len(stated.Size) == 0 {
			p.sizes = stated.Resolution
		}
	}
	return nil
}

// listedValues are the values a setting takes: a list, or an object with one
// under values. Any other shape is none.
type listedValues []string

func (v *listedValues) UnmarshalJSON(raw []byte) error {
	var list []string
	var object struct {
		Values []string `json:"values"`
	}
	if json.Unmarshal(raw, &list) == nil {
		*v = list
	} else if json.Unmarshal(raw, &object) == nil {
		*v = object.Values
	}
	return nil
}

// referenceImages is how many reference pictures an image model takes; nil when
// the row says nothing about it.
func (row *providerModel) referenceImages() *int {
	if !row.SupportedParameters.limits {
		return nil
	}
	takes := 0
	if slices.Contains(row.Architecture.InputModalities, "image") {
		takes = row.SupportedParameters.references
		if takes == 0 && bool(row.Capabilities.ImageToImage) {
			takes = 1 // it takes a picture, but not how many
		}
	}
	return &takes
}

// modelTags is a list of names; any other shape is no list.
type modelTags []string

func (t *modelTags) UnmarshalJSON(raw []byte) error {
	var names []string
	if json.Unmarshal(raw, &names) == nil {
		*t = names
	}
	return nil
}

type usdPrice struct {
	USD flexFloat `json:"usd"`
}

// maxCostPerMillion is far above any real token price: a listed price beyond it
// was given in a unit the list does not name, so it is not shown.
const maxCostPerMillion = 10_000

// costPerMillion turns a listed price into dollars per million tokens, 0 when it
// tells no price (OpenRouter lists -1 where the price depends on the route).
func costPerMillion(price flexFloat, scale float64) float64 {
	cost := float64(price) * scale
	if cost <= 0 || cost > maxCostPerMillion {
		return 0
	}
	return cost
}

// setCosts takes the prices from the first shape of the row that has any.
func (row *providerModel) setCosts(model *Model) {
	scale := 1_000_000.0
	if strings.EqualFold(strings.TrimSpace(row.Pricing.Unit), "per_million_tokens") {
		scale = 1
	}
	cached := costPerMillion(row.Pricing.CacheRead, scale)
	if cached == 0 {
		cached = costPerMillion(row.Pricing.CacheReadPer1k, 1000)
	}
	text := row.Cost.Text
	for _, cost := range [][3]float64{
		{costPerMillion(row.Price.Input.USD, 1), costPerMillion(row.Price.Output.USD, 1), costPerMillion(row.Price.CacheRead.USD, 1)},
		{costPerMillion(row.Pricing.Prompt, scale), costPerMillion(row.Pricing.Completion, scale), cached},
		{costPerMillion(text.Input.Price, 1), costPerMillion(text.Output.Price, 1), costPerMillion(text.Input.Cache.Read, 1)},
		{costPerMillion(row.XAIInput, 1e-4), costPerMillion(row.XAIOutput, 1e-4), costPerMillion(row.XAICached, 1e-4)},
		{costPerMillion(row.NovitaInput, 1e-4), costPerMillion(row.NovitaOutput, 1e-4), 0},
		{costPerMillion(row.Metadata.Pricing.Input, 1), costPerMillion(row.Metadata.Pricing.Output, 1), costPerMillion(row.Metadata.Pricing.CacheRead, 1)},
	} {
		if cost[0] > 0 || cost[1] > 0 {
			model.InputCostPerMillion, model.OutputCostPerMillion, model.CachedInputCostPerMillion = cost[0], cost[1], cost[2]
			write := func(listed, per1k flexFloat) float64 {
				if cost := costPerMillion(listed, scale); cost > 0 {
					return cost
				}
				return costPerMillion(per1k, 1000)
			}
			model.CacheWriteCostPerMillion = write(row.Pricing.CacheWrite, row.Pricing.CacheWritePer1k)
			model.CacheWrite1hCostPerMillion = write(row.Pricing.CacheWrite1h, row.Pricing.CacheWrite1hPer1k)
			return
		}
	}
}

func modelsFromProvider(rows []providerModel) []Model {
	out := make([]Model, 0, len(rows))
	for _, row := range rows {
		model := Model{
			ID:                strings.TrimSpace(row.ID),
			OwnedBy:           strings.TrimSpace(row.OwnedBy),
			ContextWindow:     int64(row.ContextLength),
			MaxOutputTokens:   int64(row.MaxOutputTokens),
			SupportsVision:    bool(row.Capabilities.Vision),
			SupportsReasoning: bool(row.Capabilities.Reasoning),
		}
		if model.MaxOutputTokens == 0 {
			model.MaxOutputTokens = int64(row.TopProvider.MaxCompletionTokens)
		}
		for _, listed := range []flexInt{row.Limit.Context, row.ContextWindow, row.MaxInputTokens,
			row.ContextSize, row.Limits.Context, row.Metadata.ContextLength} {
			if model.ContextWindow == 0 {
				model.ContextWindow = int64(listed)
			}
		}
		for _, listed := range []flexInt{row.Limit.Output, row.MaxCompletionTokens, row.MaxOutput, row.Limits.Completion} {
			if model.MaxOutputTokens == 0 {
				model.MaxOutputTokens = int64(listed)
			}
		}
		for _, modality := range row.Modalities.Input {
			if strings.HasPrefix(modality, "image") {
				model.SupportsVision = true
			}
		}
		inputs := row.Architecture.InputModalities
		if slices.Contains(inputs, "image") || slices.Contains(row.InputModalities, "image") ||
			slices.Contains(row.Metadata.Tags, "vision") || bool(row.SupportsImageIn) {
			model.SupportsVision = true
		}
		if slices.Contains(row.Features, "reasoning") || slices.Contains(row.Metadata.Tags, "reasoning") || bool(row.SupportsReasoning) {
			model.SupportsReasoning = true
		}
		if slices.Contains(row.SupportedParameters.names, "reasoning") {
			model.SupportsReasoning = true
		}
		if stated := row.Capabilities.PDFUpload; stated != nil {
			takes := bool(*stated)
			model.TakesPDF = &takes
		} else if len(inputs) > 0 {
			// OpenRouter: "file" is a model that reads the file itself.
			takes := slices.Contains(inputs, "file")
			model.TakesPDF = &takes
		}
		model.ReferenceImages = row.referenceImages()
		if row.SupportedParameters.limits {
			model.ImageSizes = append([]string{}, row.SupportedParameters.sizes...)
			model.ImageAspects = row.SupportedParameters.aspects
		}
		model.ReasoningEfforts = row.efforts()
		model.Settings = row.settings()
		model.RetiresOn = plainDate(row.ExpirationDate)
		if model.RetiresOn == "" {
			model.RetiresOn = plainDate(row.RetirementDate)
		}
		outputs := row.Architecture.OutputModalities
		if len(outputs) == 0 {
			outputs = row.Modalities.Output
		}
		if len(outputs) == 0 {
			outputs = row.OutputModalities
		}
		model.Mode = providerModelMode(row.Category, outputs)
		if row.Capabilities.Speech {
			model.Mode = ModeSpeech
		}
		if model.Mode != ModeSpeech && model.Mode != ModeMusic { // sound is not priced by tokens
			row.setCosts(&model)
		}
		if price := row.Pricing; model.Mode == ModeMusic {
			track := TrackPrice{PerTrack: float64(price.PerGeneration), PerSecond: float64(price.PerSecond),
				PerInterval: float64(price.PerInterval), Interval: float64(price.Interval), Minimum: float64(price.Minimum)}
			if track.Cost(1) > 0 {
				model.Track = &track
			}
		}
		model.SubscriptionIncluded = row.Subscription.Included
		if row.Subscription.Included != nil && *row.Subscription.Included {
			model.SubscriptionInputMultiplier = float64(row.Subscription.InputTokenMultiplier)
		}
		if model.ContextWindow > 0 || model.MaxOutputTokens > 0 ||
			model.InputCostPerMillion > 0 || model.OutputCostPerMillion > 0 ||
			model.Mode != "" || model.SupportsVision || model.SupportsReasoning {
			model.MetadataSource = "provider"
		}
		out = append(out, model)
	}
	return out
}

// reasoningLevels are the effort levels a connection can set, weakest first.
var reasoningLevels = []string{"none", "minimal", "low", "medium", "high", "xhigh", "max"}

// efforts are the levels the row says the model has. A model that must reason
// has no "none"; one that says it need not has it.
func (row *providerModel) efforts() []string {
	var reasoning struct {
		Supported []string `json:"supported_efforts"`
		Mandatory *bool    `json:"mandatory"`
	}
	_ = json.Unmarshal(row.Reasoning, &reasoning)
	listed := reasoning.Supported
	if len(listed) == 0 {
		_ = json.Unmarshal(row.ReasoningEfforts, &listed)
	}
	must := reasoning.Mandatory != nil && *reasoning.Mandatory
	if len(listed) == 0 {
		if !must {
			return nil
		}
		listed = reasoningLevels
	} else if reasoning.Mandatory != nil && !must {
		listed = append([]string{"none"}, listed...)
	}
	var out []string
	for _, level := range reasoningLevels {
		if slices.Contains(listed, level) && !(must && level == "none") {
			out = append(out, level)
		}
	}
	return out
}

// plainDate is the day of a value that starts with one (YYYY-MM-DD), or "".
func plainDate(raw json.RawMessage) string {
	var text string
	if json.Unmarshal(raw, &text) != nil || len(text) < 10 {
		return ""
	}
	if _, err := time.Parse(time.DateOnly, text[:10]); err != nil {
		return ""
	}
	return text[:10]
}

// ModeSpeech is the mode of a text-to-speech model.
const ModeSpeech = "audio_speech"

func providerModelMode(category string, outputs []string) string {
	hasImage, hasText := false, false
	for _, modality := range outputs {
		switch strings.ToLower(strings.TrimSpace(modality)) {
		case "image":
			hasImage = true
		case "text":
			hasText = true
		case "speech":
			return ModeSpeech
		}
	}
	switch {
	case strings.EqualFold(strings.TrimSpace(category), "image"):
		return "image_generation"
	case hasImage && !hasText:
		return "image_generation"
	case hasText:
		return "chat"
	}
	return strings.TrimSpace(category)
}

func sortedModels(models []Model) []Model {
	out := make([]Model, 0, len(models))
	for _, m := range models {
		if strings.TrimSpace(m.ID) == "" {
			continue
		}
		out = append(out, m)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

// flexInt accepts JSON numbers or numeric strings and ignores non-numeric
// values.
type flexInt int64

func (v *flexInt) UnmarshalJSON(raw []byte) error {
	text := strings.Trim(strings.TrimSpace(string(raw)), `"`)
	if text == "" || text == "null" {
		return nil
	}
	if n, err := strconv.ParseInt(text, 10, 64); err == nil {
		*v = flexInt(n)
		return nil
	}
	if f, err := strconv.ParseFloat(text, 64); err == nil {
		*v = flexInt(int64(f))
	}
	return nil
}

type flexFloat float64

func (v *flexFloat) UnmarshalJSON(raw []byte) error {
	text := strings.Trim(strings.TrimSpace(string(raw)), `"`)
	if text == "" || text == "null" {
		return nil
	}
	if f, err := strconv.ParseFloat(text, 64); err == nil {
		*v = flexFloat(f)
	}
	return nil
}

// flexBool accepts a boolean or an object with a "supported" boolean, and
// ignores other shapes.
type flexBool bool

func (v *flexBool) UnmarshalJSON(raw []byte) error {
	var flag bool
	if json.Unmarshal(raw, &flag) == nil {
		*v = flexBool(flag)
		return nil
	}
	var object struct {
		Supported bool `json:"supported"`
	}
	if json.Unmarshal(raw, &object) == nil {
		*v = flexBool(object.Supported)
	}
	return nil
}

// stringOnly reads an optional string field that other backends may shape
// differently.
func stringOnly(v any) string {
	s, _ := v.(string)
	return s
}
