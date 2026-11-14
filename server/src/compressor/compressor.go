// Package compressor owns the LLMLingua-2 compression pipeline
// (spec §4A: "The Async Mid-Tier Cleaner").
//
// Contract:
//   - Runs as an async background worker over chatlog turns; never
//     on the prompt path.
//   - Compressed strings land in the chatlog.compressed column
//     (storage owns the column; this package owns the process).
//   - Primary method: clientside (browser, @atjsh/llmlingua-2).
//     Backup: server-side ONNX via Hugot in a separate low-priority
//     process. Both models have a 512-token context limit.
//   - Graceful fallback: if a rebuild fires before compression
//     finishes, raw content is used — compression must never block
//     the Scroll.
//   - Default compression rate 0.65 (configurable, ~0.55–0.7 valid);
//     force_tokens for \n, ", ', `, :, and active character names.
//
// Until the webui exists, this is a no-op stub.
package compressor

// Compress compresses one turn's text. Placeholder: returns input
// unchanged until the pipeline lands.
func Compress(text string) string { return text }
