package chat

import "testing"

// TestStreamSlotsKeepUniverseAndGroupOffMain pins B-15: the universe reaction
// and a grouped party response stream on reserved slots, so a job snapshot's
// main buffer is never overwritten by a reaction.
func TestStreamSlotsKeepUniverseAndGroupOffMain(t *testing.T) {
	t.Parallel()
	jm := bareJobManager()
	job := &Job{
		ID: "job", ChatID: 1,
		buffers:   map[int64]string{},
		reasoning: map[int64]string{},
	}
	jm.emitReply(job, ReplyEvent{Kind: ReplyEventDelta, Member: StreamMain, Text: "main"})
	jm.emitReply(job, ReplyEvent{Kind: ReplyEventPartyStart, Member: StreamPartyGroup})
	jm.emitReply(job, ReplyEvent{Kind: ReplyEventPartyDelta, Member: StreamPartyGroup, Text: "group"})
	jm.emitReply(job, ReplyEvent{Kind: ReplyEventPartyStart, Member: StreamUniverseReaction})
	jm.emitReply(job, ReplyEvent{Kind: ReplyEventPartyDelta, Member: StreamUniverseReaction, Text: "universe"})
	jm.emitReply(job, ReplyEvent{Kind: ReplyEventPartyDone, Member: StreamUniverseReaction, Text: "universe done"})

	if job.buffers[StreamMain] != "main" {
		t.Fatalf("main buffer = %q", job.buffers[StreamMain])
	}
	if job.buffers[StreamPartyGroup] != "group" {
		t.Fatalf("group buffer = %q", job.buffers[StreamPartyGroup])
	}
	if job.buffers[StreamUniverseReaction] != "universe done" {
		t.Fatalf("universe buffer = %q", job.buffers[StreamUniverseReaction])
	}
	if job.Phase != "universe" {
		t.Fatalf("phase = %q, want universe", job.Phase)
	}
}
