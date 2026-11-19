package chat

import (
	"encoding/json"
	"fmt"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/chatsettings"
)

// ContextSettingsPatch is the per-chat window budget override. Nil fields
// inherit; clear names return to inherited values. Zero values are
// treated as unset by the readers.
type ContextSettingsPatch struct {
	MinTokens    *int     `json:"min_tokens,omitempty"`
	MaxTokens    *int     `json:"max_tokens,omitempty"`
	RebuildTurns *int     `json:"rebuild_turns,omitempty"`
	Clear        []string `json:"clear,omitempty"`
}

// validate rejects impossible budgets before anything is written.
func (p ContextSettingsPatch) validate() error {
	if p.MinTokens != nil && (*p.MinTokens < 0 || *p.MinTokens > 2_000_000) {
		return fmt.Errorf("%w: context min_tokens must be 0..2000000", apperr.ErrValidation)
	}
	if p.MaxTokens != nil && (*p.MaxTokens < 0 || *p.MaxTokens > 2_000_000) {
		return fmt.Errorf("%w: context max_tokens must be 0..2000000", apperr.ErrValidation)
	}
	if p.MinTokens != nil && p.MaxTokens != nil && *p.MaxTokens > 0 && *p.MinTokens > *p.MaxTokens {
		return fmt.Errorf("%w: context min_tokens exceeds max_tokens", apperr.ErrValidation)
	}
	if p.RebuildTurns != nil && (*p.RebuildTurns < 0 || *p.RebuildTurns > 256) {
		return fmt.Errorf("%w: context rebuild_turns must be 0..256", apperr.ErrValidation)
	}
	return nil
}

// CompressorSettingsPatch is the per-chat browser-compressor override.
// Nil fields inherit the profile config.
type CompressorSettingsPatch struct {
	Enabled      *bool    `json:"enabled,omitempty"`
	Rate         *float64 `json:"rate,omitempty"`
	KeepTurns    *int     `json:"keep_turns,omitempty"`
	MinChars     *int     `json:"min_chars,omitempty"`
	ChunkSize    *int     `json:"chunk_size,omitempty"`
	ChunkOverlap *int     `json:"chunk_overlap,omitempty"`
	Model        *string  `json:"model,omitempty"`
	Quantize     *string  `json:"quantize,omitempty"`
	Clear        []string `json:"clear,omitempty"`
}

// validCompressorQuantize matches the browser worker's ONNX dtypes.
var validCompressorQuantize = map[string]bool{
	"auto": true, "q8": true, "q4": true, "q4f16": true, "fp16": true, "fp32": true,
}

// validate keeps the chat override inside the worker's supported range.
func (p CompressorSettingsPatch) validate() error {
	if p.Rate != nil && (*p.Rate < 0 || *p.Rate > 1) {
		return fmt.Errorf("%w: compressor rate must be 0..1", apperr.ErrValidation)
	}
	if p.KeepTurns != nil && (*p.KeepTurns < 0 || *p.KeepTurns > 10_000) {
		return fmt.Errorf("%w: compressor keep_turns must be 0..10000", apperr.ErrValidation)
	}
	if p.MinChars != nil && (*p.MinChars < 0 || *p.MinChars > 1_000_000) {
		return fmt.Errorf("%w: compressor min_chars must be 0..1000000", apperr.ErrValidation)
	}
	if p.ChunkSize != nil && *p.ChunkSize != 128 && *p.ChunkSize != 256 && *p.ChunkSize != 512 {
		return fmt.Errorf("%w: compressor chunk_size must be 128, 256, or 512", apperr.ErrValidation)
	}
	if p.ChunkOverlap != nil && (*p.ChunkOverlap < 0 || *p.ChunkOverlap > 30) {
		return fmt.Errorf("%w: compressor chunk_overlap must be 0..30", apperr.ErrValidation)
	}
	if p.Model != nil && len([]rune(*p.Model)) > 200 {
		return fmt.Errorf("%w: compressor model id is too long", apperr.ErrValidation)
	}
	if p.Quantize != nil && !validCompressorQuantize[*p.Quantize] {
		return fmt.Errorf("%w: compressor quantize must be auto|q8|q4|q4f16|fp16|fp32", apperr.ErrValidation)
	}
	return nil
}

// ParseCompressorSettings decodes the stored chat override for the
// SessionInfo prefill. Unknown/garbage blobs yield nil.
func ParseCompressorSettings(raw string) map[string]any {
	if len(raw) == 0 {
		return nil
	}
	out := map[string]any{}
	if err := json.Unmarshal([]byte(raw), &out); err != nil || len(out) == 0 {
		return nil
	}
	return out
}

// contextSettingsFromSettings returns the raw chat override (zero fields
// when absent).
func contextSettingsFromSettings(settings map[string]string) chatsettings.ContextSettings {
	return chatsettings.ParseContextSettings(settings[chatsettings.Context])
}
