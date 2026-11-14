// Package tokenizer implements the spec's "Token Abstract Layer":
// an abstract token counter (cl100k_base, o200k_base, SentencePiece,
// Llama3 tokenizer, etc) chosen "based on API connection".
//
// The Scroll math needs token counts, not token IDs, so the interface
// is deliberately tiny: Count(text) int.
//
// Selection order: the connection's config tokenizer field (direct
// override surfaced as ResolvedConnection.Tokenizer) wins; otherwise
// infer from the connection's model name; otherwise default to
// cl100k_base.
package tokenizer

import (
	"fmt"
	"strings"
	"sync"

	"github.com/pkoukk/tiktoken-go"

	"chronicles-decree/server/src/api"
)

// Encoding names accepted in connection config (spec names them
// explicitly: cl100k_base, o200k_base; p50k/r40k are legacy family
// members of the same BPE lineage).
const (
	EncCl100k = "cl100k_base"
	EncO200k  = "o200k_base"
	EncP50k   = "p50k_base"
	EncR40k   = "r40k_base"
)

// DefaultEncoding when neither config nor model name says otherwise.
const DefaultEncoding = EncCl100k

// Counter counts tokens for one connection.
type Counter interface {
	Count(text string) int
	Encoding() string
}

// tiktokenCounter counts with a real tiktoken BPE encoding.
type tiktokenCounter struct {
	tke *tiktoken.Tiktoken
	enc string
}

// Count returns the token count of text. It uses EncodeOrdinary so
// special tokens (e.g. <|endoftext|>) are counted as ordinary text,
// matching how prompt text is treated by the Scroll math.
func (c *tiktokenCounter) Count(text string) int {
	return len(c.tke.EncodeOrdinary(text))
}

func (c *tiktokenCounter) Encoding() string { return c.enc }

// unknownCounter counts runes for unknown/non-BPE tokenizers. It is
// deliberately a rough over-estimate-safe stand-in: the Scroll math
// only needs counts to decide *when* to rebuild, and rune count is a
// conservative upper bound for any tokenizer whose tokens cover
// multi-rune units (which is all of them).
type unknownCounter struct{ enc string }

func (c *unknownCounter) Count(text string) int { return len([]rune(text)) }
func (c *unknownCounter) Encoding() string      { return c.enc }

// Registry caches one counter per encoding name. LoadBPE on first use
// so import cost stays off the startup path.
var registry = &sync.Map{} // map[string]Counter

func counterFor(enc string) (Counter, error) {
	if c, ok := registry.Load(enc); ok {
		return c.(Counter), nil
	}
	tke, err := tiktoken.GetEncoding(enc)
	if err != nil {
		return nil, fmt.Errorf("tokencount: encoding %q: %w", enc, err)
	}
	c := &tiktokenCounter{tke: tke, enc: enc}
	actual, _ := registry.LoadOrStore(enc, c)
	return actual.(Counter), nil
}

// IsBPEEncoding reports whether name is a tiktoken BPE encoding this
// package can count exactly. Anything else (SentencePiece, Llama3,
// etc.) falls back to the rune counter.
func IsBPEEncoding(name string) bool {
	switch name {
	case EncCl100k, EncO200k, EncP50k, EncR40k:
		return true
	}
	return false
}

// ForConnection resolves the counter for a connection:
//  1. rc.Tokenizer if set (the connection config's direct override —
//     a known BPE name counts exactly, anything else counts runes);
//  2. else inferred from the model name (gpt-4o -> o200k_base, ...);
//  3. else DefaultEncoding.
//
// Falls back to the rune counter if the configured/inferred encoding
// cannot be loaded, so counting never blocks the Scroll.
func ForConnection(rc api.ResolvedConnection) (Counter, error) {
	enc := pickEncoding(rc)
	if IsBPEEncoding(enc) {
		if c, err := counterFor(enc); err == nil {
			return c, nil
		}
	}
	return &unknownCounter{enc: enc}, nil
}

// pickEncoding centralizes the override -> model -> default decision.
func pickEncoding(rc api.ResolvedConnection) string {
	if v := strings.TrimSpace(rc.Tokenizer); v != "" {
		return v
	}
	if rc.Model != "" {
		// MODEL_PREFIX_TO_ENCODING maps prefixes (gpt-4o-*) -> encoding.
		// Try exact model name first via EncodingForModel, which knows
		// MODEL_TO_ENCODING (gpt-4o -> o200k_base, gpt-4 -> cl100k, ...).
		if _, err := tiktoken.EncodingForModel(rc.Model); err == nil {
			if enc, ok := tiktoken.MODEL_TO_ENCODING[rc.Model]; ok {
				return enc
			}
		}
		// Fall back to the longest matching prefix entry (gpt-4o-mini
		// -> "gpt-4o-" -> o200k_base).
		for prefix, enc := range tiktoken.MODEL_PREFIX_TO_ENCODING {
			if strings.HasPrefix(rc.Model, prefix) {
				return enc
			}
		}
	}
	return DefaultEncoding
}
