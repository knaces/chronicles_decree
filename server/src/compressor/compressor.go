// Package compressor owns the LLMLingua-2 compression pipeline
// (spec §4A: "The Async Mid-Tier Cleaner").
//
// Contract:
//   - Runs as an async background worker over chatlog turns; never
//     on the prompt path.
//   - Compressed strings land in chatlog.compressed / compressed_text
//     (storage owns the columns; this package owns the process).
//   - Primary method: clientside (browser, @atjsh/llmlingua-2).
//     Backup: server-side ONNX via Hugot in a separate low-priority
//     process. Both models have a 512-token context limit.
//   - Graceful fallback: if a rebuild fires before compression
//     finishes, raw content is used — compression must never block
//     the Scroll.
//   - Default compression rate 0.65 (configurable, ~0.55–0.7 valid);
//     force_tokens for \n, ", ', `, :, and active character names.
//
// The browser worker is the only implementation today. Provider is the
// server-side seam (D-003/D-032): a future implementation (pure-Go
// extractive, CGO ONNX, or a sidecar) plugs in here without touching chat,
// Scroll, or the HTTP layer.
package compressor

import "context"

// Provider is one server-side compression backend.
//
// Implementations must be safe for concurrent use, must not block the
// Scroll (scroll.Compressor is the async seam), and must return the input
// unchanged with a nil error when they cannot compress. Name identifies the
// backend in the debug view.
//
// Removal condition: implement one or delete the seam when D-003/D-032 is
// decided.
type Provider interface {
	Compress(ctx context.Context, text string, rate float64) (string, error)
	Name() string
}
