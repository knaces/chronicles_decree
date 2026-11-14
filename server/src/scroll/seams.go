package scroll

import "context"

// Seams for the background engines that produce recalculated text.
// The Scroll only READS their output (chatlog.compressed_text /
// chatlog.summary); these interfaces exist so the engine can ask for
// recalculation at checkpoints when the data is stale — the
// implementations (compressor package / summarizer package) plug in
// without touching chat or the scroll call sites.
//
// Control direction: the compressor NEVER notifies the Scroll. The
// Scroll either proceeds with raw text or asks the compressor to
// compress specific turns before finishing a rebuild. Deferred user
// config (TODO): "background only" (default, never waits) /
// "background + force-wait" / "force-wait only" (more latency, more
// CPU friendly).
//
// Per the architecture: the background compressor WRITES
// compressed_text itself; the summarizer/<preplan> path is chat's
// save-time concern. Both interfaces are therefore advisory no-ops
// for now; the engine always falls back to raw text.

// Compressor requests background compression of one turn's text.
type Compressor interface {
	// Compress asks the background compressor to (re)compress the
	// given turn. Implementations must be async; a synchronous no-op
	// is fine.
	Compress(chatID, turnID int64, text string)
}

// CompressorWaiter is the force-wait half of the deferred config: the
// scroll can block until specific turns are compressed before it
// finishes a rebuild. Not implemented yet (no-op).
type CompressorWaiter interface {
	// Wait blocks until the turn has compressed text or fails.
	Wait(ctx context.Context, chatID, turnID int64) error
}

// Summarizer requests a recalculated summary for one turn.
type Summarizer interface {
	// Summarize asks for a refreshed <preplan> summary of the turn.
	Summarize(chatID, turnID int64, text string)
}

// NoopCompressor performs no work (compression is currently a
// no-op stub; the in-browser LLMLingua-2 path lands with the webui).
type NoopCompressor struct{}

// Compress implements Compressor.
func (NoopCompressor) Compress(int64, int64, string) {}

// NoopSummarizer performs no work (preplan extraction is chat's
// save-time concern; this seam is reserved for recalculated summaries).
type NoopSummarizer struct{}

// Summarize implements Summarizer.
func (NoopSummarizer) Summarize(int64, int64, string) {}
