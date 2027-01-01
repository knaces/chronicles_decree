package provider

import (
	"bytes"
	"encoding/json"
	"io"
	"strings"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	vals "chronicles-decree/server/internal/values"
)

func decodeStrict(raw json.RawMessage, dest any, what string) error {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return apperr.Validation("invalid "+what, what+" is required")
	}
	if trimmed[0] != '{' {
		return apperr.Validation("invalid "+what, what+" must be a JSON object")
	}
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dest); err != nil {
		return apperr.Validation("invalid "+what, err.Error())
	}
	var trailing any
	if err := dec.Decode(&trailing); err != io.EOF {
		return apperr.Validation("invalid "+what, "unexpected trailing data")
	}
	return nil
}

func parseProviderConfig(raw json.RawMessage) (ProviderConfig, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || string(trimmed) == "null" {
		return ProviderConfig{}, nil
	}
	var cfg ProviderConfig
	if err := decodeStrict(trimmed, &cfg, "provider_config"); err != nil {
		return ProviderConfig{}, err
	}
	var err error
	if cfg.Allow, err = normalizeNameList(cfg.Allow, "provider_config.allow"); err != nil {
		return ProviderConfig{}, err
	}
	if cfg.Order, err = normalizeNameList(cfg.Order, "provider_config.order"); err != nil {
		return ProviderConfig{}, err
	}
	if cfg.Fallback, err = normalizeNameList(cfg.Fallback, "provider_config.fallback"); err != nil {
		return ProviderConfig{}, err
	}
	return cfg, nil
}

func normalizeNameList(values []string, field string) ([]string, error) {
	if len(values) == 0 {
		return nil, nil
	}
	out := make([]string, 0, len(values))
	seen := map[string]bool{}
	for _, value := range values {
		trimmed := strings.TrimSpace(value)
		if trimmed == "" {
			return nil, apperr.Validation("invalid "+field, "entries must be non-empty")
		}
		key := strings.ToLower(trimmed)
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, trimmed)
	}
	return out, nil
}

// validateConnectionType checks the closed connection type set.
func validateConnectionType(connType string) error {
	switch connType {
	case "chat", "image", "tts", "music", "embedding":
		return nil
	}
	return apperr.Validation("invalid connection type", "type must be chat, image, tts, music, or embedding")
}

func parseConnectionOptions(connType string, raw json.RawMessage) (map[string]any, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || string(trimmed) == "null" {
		return map[string]any{}, nil
	}
	switch connType {
	case "chat":
		var opts ChatOptions
		if err := decodeStrict(trimmed, &opts, "options"); err != nil {
			return nil, err
		}
		return normalizeChatOptions(opts)
	case "image":
		var opts ImageOptions
		if err := decodeStrict(trimmed, &opts, "options"); err != nil {
			return nil, err
		}
		return normalizeImageOptions(opts)
	case "tts":
		var opts SpeechOptions
		if err := decodeStrict(trimmed, &opts, "options"); err != nil {
			return nil, err
		}
		return normalizeSpeechOptions(opts)
	case "music":
		var opts MusicOptions
		if err := decodeStrict(trimmed, &opts, "options"); err != nil {
			return nil, err
		}
		return normalizeMusicOptions(opts)
	case "embedding":
		var opts EmbeddingOptions
		if err := decodeStrict(trimmed, &opts, "options"); err != nil {
			return nil, err
		}
		if err := validateExtraParams(opts.ExtraParams); err != nil {
			return nil, err
		}
		out := map[string]any{}
		if v := opts.MinSimilarity; v != nil {
			if *v < 0 || *v > 1 {
				return nil, apperr.Validation("invalid options", "min_similarity must be from 0 to 1")
			}
			out["min_similarity"] = *v
		}
		if len(opts.ExtraParams) > 0 {
			out["extra_params"] = opts.ExtraParams
		}
		return out, nil
	default:
		return nil, validateConnectionType(connType)
	}
}

func normalizeChatOptions(opts ChatOptions) (map[string]any, error) {
	if opts.Temperature != nil && (*opts.Temperature < 0 || *opts.Temperature > 2) {
		return nil, apperr.Validation("invalid options", "temperature must be in 0..2")
	}
	if opts.TopP != nil && (*opts.TopP < 0 || *opts.TopP > 1) {
		return nil, apperr.Validation("invalid options", "top_p must be in 0..1")
	}
	if opts.TopK != nil && *opts.TopK < 0 {
		return nil, apperr.Validation("invalid options", "top_k must be >= 0")
	}
	if opts.MaxTokens != nil && *opts.MaxTokens <= 0 {
		return nil, apperr.Validation("invalid options", "max_tokens must be > 0")
	}
	if opts.MaxCompletionTokens != nil && *opts.MaxCompletionTokens <= 0 {
		return nil, apperr.Validation("invalid options", "max_completion_tokens must be > 0")
	}
	if opts.FrequencyPenalty != nil && (*opts.FrequencyPenalty < -2 || *opts.FrequencyPenalty > 2) {
		return nil, apperr.Validation("invalid options", "frequency_penalty must be in -2..2")
	}
	if opts.PresencePenalty != nil && (*opts.PresencePenalty < -2 || *opts.PresencePenalty > 2) {
		return nil, apperr.Validation("invalid options", "presence_penalty must be in -2..2")
	}
	if opts.MinP != nil && (*opts.MinP < 0 || *opts.MinP > 1) {
		return nil, apperr.Validation("invalid options", "min_p must be in 0..1")
	}
	if opts.TopA != nil && (*opts.TopA < 0 || *opts.TopA > 1) {
		return nil, apperr.Validation("invalid options", "top_a must be in 0..1")
	}
	if opts.RepetitionPenalty != nil && (*opts.RepetitionPenalty < 0 || *opts.RepetitionPenalty > 2) {
		return nil, apperr.Validation("invalid options", "repetition_penalty must be in 0..2")
	}
	if len(opts.Stop) > 0 {
		for _, stop := range opts.Stop {
			if stop == "" {
				return nil, apperr.Validation("invalid options", "stop entries must be non-empty")
			}
		}
	}
	var reasoningEffort string
	if opts.ReasoningEffort != nil {
		value := strings.ToLower(strings.TrimSpace(*opts.ReasoningEffort))
		switch value {
		case "", "none", "minimal", "low", "medium", "high", "xhigh", "max":
			reasoningEffort = value
		default:
			return nil, apperr.Validation("invalid options", "reasoning_effort must be none|minimal|low|medium|high|xhigh|max")
		}
	}
	if err := validateExtraParams(opts.ExtraParams); err != nil {
		return nil, err
	}

	// Canonical output cap: max_completion_tokens folds into MaxTokens and the
	// duplicate is cleared. When both are supplied, max_completion_tokens wins.
	maxTokens := opts.MaxTokens
	if opts.MaxCompletionTokens != nil {
		maxTokens = opts.MaxCompletionTokens
	}

	out := map[string]any{}
	if opts.Temperature != nil {
		out["temperature"] = *opts.Temperature
	}
	if opts.TopP != nil {
		out["top_p"] = *opts.TopP
	}
	if opts.TopK != nil {
		out["top_k"] = *opts.TopK
	}
	if maxTokens != nil {
		out["max_tokens"] = *maxTokens
	}
	if opts.FrequencyPenalty != nil {
		out["frequency_penalty"] = *opts.FrequencyPenalty
	}
	if opts.PresencePenalty != nil {
		out["presence_penalty"] = *opts.PresencePenalty
	}
	if opts.Seed != nil {
		out["seed"] = *opts.Seed
	}
	if len(opts.Stop) > 0 {
		out["stop"] = append([]string(nil), opts.Stop...)
	}
	if opts.MinP != nil {
		out["min_p"] = *opts.MinP
	}
	if opts.TopA != nil {
		out["top_a"] = *opts.TopA
	}
	if opts.RepetitionPenalty != nil {
		out["repetition_penalty"] = *opts.RepetitionPenalty
	}
	if opts.Reasoning != nil {
		if value := strings.TrimSpace(*opts.Reasoning); value != "" {
			out["reasoning"] = value
		}
	}
	if reasoningEffort != "" {
		out["reasoning_effort"] = reasoningEffort
	}
	if opts.Thinking != nil {
		out["thinking"] = *opts.Thinking
	}
	if opts.IncludeReasoning != nil {
		out["include_reasoning"] = *opts.IncludeReasoning
	}
	if opts.PDFInput != nil {
		switch value := strings.TrimSpace(*opts.PDFInput); value {
		case "":
		case "on", "off":
			out[optionPDFInput] = value
		default:
			return nil, apperr.Validation("invalid options", `pdf_input must be "on" or "off"`)
		}
	}
	if len(opts.ExtraParams) > 0 {
		out["extra_params"] = vals.CloneMap(opts.ExtraParams)
	}
	return out, nil
}

func normalizeImageOptions(opts ImageOptions) (map[string]any, error) {
	if opts.Width != nil && *opts.Width <= 0 {
		return nil, apperr.Validation("invalid options", "width must be > 0")
	}
	if opts.Height != nil && *opts.Height <= 0 {
		return nil, apperr.Validation("invalid options", "height must be > 0")
	}
	if opts.Steps != nil && *opts.Steps <= 0 {
		return nil, apperr.Validation("invalid options", "steps must be > 0")
	}
	if opts.CFG != nil && *opts.CFG < 0 {
		return nil, apperr.Validation("invalid options", "cfg must be >= 0")
	}
	if opts.N != nil && *opts.N < 1 {
		return nil, apperr.Validation("invalid options", "n must be >= 1")
	}
	if opts.DailyMax != nil && *opts.DailyMax < 0 {
		return nil, apperr.Validation("invalid options", "daily_max must be >= 0")
	}
	if err := validateExtraParams(opts.ExtraParams); err != nil {
		return nil, err
	}
	out := map[string]any{}
	if opts.Size != nil {
		if value := strings.TrimSpace(*opts.Size); value != "" {
			out["size"] = value
		}
	}
	if opts.Width != nil {
		out["width"] = *opts.Width
	}
	if opts.Height != nil {
		out["height"] = *opts.Height
	}
	if opts.Steps != nil {
		out["steps"] = *opts.Steps
	}
	if opts.CFG != nil {
		out["cfg"] = *opts.CFG
	}
	if opts.NegativePrompt != nil {
		if value := strings.TrimSpace(*opts.NegativePrompt); value != "" {
			out["negative_prompt"] = value
		}
	}
	if opts.Seed != nil {
		out["seed"] = *opts.Seed
	}
	if opts.N != nil {
		out["n"] = *opts.N
	}
	if opts.DailyMax != nil && *opts.DailyMax > 0 {
		out["daily_max"] = *opts.DailyMax
	}
	if opts.SendAvatars != nil && *opts.SendAvatars {
		out["send_avatars"] = true
	}
	if opts.Quality != nil {
		if value := strings.TrimSpace(*opts.Quality); value != "" {
			out["quality"] = value
		}
	}
	if opts.Style != nil {
		if value := strings.TrimSpace(*opts.Style); value != "" {
			out["style"] = value
		}
	}
	if opts.ResponseFormat != nil {
		if value := strings.TrimSpace(*opts.ResponseFormat); value != "" {
			out["response_format"] = value
		}
	}
	for key, value := range map[string]*string{"sampler": opts.Sampler, "scheduler": opts.Scheduler} {
		if value != nil && strings.TrimSpace(*value) != "" {
			out[key] = strings.TrimSpace(*value)
		}
	}
	if len(opts.Workflow) > 0 {
		if err := api.CheckWorkflow(opts.Workflow); err != nil {
			return nil, apperr.Validation(err.Error(), "workflow")
		}
		out["workflow"] = vals.CloneMap(opts.Workflow)
	}
	if len(opts.ExtraParams) > 0 {
		out["extra_params"] = vals.CloneMap(opts.ExtraParams)
	}
	return out, nil
}

func validateExtraParams(extra map[string]any) error {
	for key := range extra {
		trimmed := strings.TrimSpace(key)
		if trimmed == "" {
			return apperr.Validation("invalid options", "extra_params keys must be non-empty")
		}
		for _, r := range key {
			if r < 0x20 || r == 0x7f {
				return apperr.Validation("invalid options", "extra_params key contains invalid characters")
			}
		}
	}
	return nil
}

// parseJSONObjectRaw validates a raw JSON object envelope and returns both the
// decoded map and the stored raw object text. Empty/null becomes {}.
func parseJSONObjectRaw(raw json.RawMessage, field string) (map[string]any, string, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || string(trimmed) == "null" {
		return map[string]any{}, "{}", nil
	}
	if trimmed[0] != '{' {
		return nil, "", apperr.Validation("invalid "+field, field+" must be a JSON object")
	}
	var out map[string]any
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	if err := dec.Decode(&out); err != nil {
		return nil, "", apperr.Validation("invalid "+field, err.Error())
	}
	var trailing any
	if err := dec.Decode(&trailing); err != io.EOF {
		return nil, "", apperr.Validation("invalid "+field, "unexpected trailing data")
	}
	if out == nil {
		out = map[string]any{}
	}
	return out, string(trimmed), nil
}

// parsePartyConfig decodes the strict connection party behavior object.
// Unknown keys and wrong types are rejected; empty/null becomes the zero
// configuration. max_window is not a setting and is dropped, so saved or
// exported data that holds it still loads.
func parsePartyConfig(raw json.RawMessage) (PartyConfig, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || string(trimmed) == "null" {
		return PartyConfig{}, nil
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(trimmed, &fields) == nil {
		if _, ok := fields["max_window"]; ok {
			delete(fields, "max_window")
			data, err := json.Marshal(fields)
			if err != nil {
				return PartyConfig{}, apperr.Internal(err)
			}
			trimmed = data
		}
	}
	var cfg PartyConfig
	if err := decodeStrict(trimmed, &cfg, "party"); err != nil {
		return PartyConfig{}, err
	}
	return cfg, nil
}

func partyConfigMap(cfg PartyConfig) map[string]any {
	out := map[string]any{}
	if cfg.Specialize {
		out["specialize"] = true
	}
	return out
}

func parsePartyMap(raw json.RawMessage) (map[string]any, error) {
	cfg, err := parsePartyConfig(raw)
	if err != nil {
		return nil, err
	}
	return partyConfigMap(cfg), nil
}

func canonicalPartyMap(raw map[string]any) (map[string]any, error) {
	if len(raw) == 0 {
		return map[string]any{}, nil
	}
	data, err := json.Marshal(raw)
	if err != nil {
		return nil, apperr.Validation("invalid party", err.Error())
	}
	return parsePartyMap(data)
}

// validateExtraHeaders checks the headers to store and returns them under their
// canonical names, so that one header has one key in every stored list.
func validateExtraHeaders(headers map[string]string) (map[string]string, error) {
	if err := api.ValidateHeaders(headers); err != nil {
		return nil, apperr.Validation("extra headers: "+err.Error(), "extra_headers")
	}
	out := make(map[string]string, len(headers))
	for name, value := range headers {
		out[api.CanonicalHeaderName(name)] = value
	}
	return out, nil
}

func validateTokenizerName(name string) (string, error) {
	trimmed := strings.TrimSpace(name)
	if trimmed == "" {
		return "", nil
	}
	if len(trimmed) > 64 {
		return "", apperr.Validation("invalid tokenizer", "tokenizer name is too long")
	}
	for _, r := range trimmed {
		switch {
		case r >= 'a' && r <= 'z':
		case r >= 'A' && r <= 'Z':
		case r >= '0' && r <= '9':
		case r == '_' || r == '-' || r == '.':
		default:
			return "", apperr.Validation("invalid tokenizer", "tokenizer name contains invalid characters")
		}
	}
	return trimmed, nil
}

func marshalJSONObject(value any) (string, error) {
	data, err := json.Marshal(value)
	if err != nil {
		return "", err
	}
	return string(data), nil
}

func unmarshalStringMap(raw string) (map[string]string, error) {
	out := map[string]string{}
	if strings.TrimSpace(raw) == "" {
		return out, nil
	}
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		return nil, err
	}
	if out == nil {
		out = map[string]string{}
	}
	return out, nil
}

func unmarshalObject(raw string) (map[string]any, error) {
	out := map[string]any{}
	if strings.TrimSpace(raw) == "" {
		return out, nil
	}
	dec := json.NewDecoder(strings.NewReader(raw))
	if err := dec.Decode(&out); err != nil {
		return nil, err
	}
	if out == nil {
		out = map[string]any{}
	}
	return out, nil
}
