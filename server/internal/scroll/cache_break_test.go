package scroll

import (
	"context"
	"reflect"
	"strings"
	"testing"

	"chronicles-decree/server/internal/lore"
)

// cachedPrefixes renders blocks and returns the full prompt text up to each
// cache break, so tests compare what a provider would cache.
func cachedPrefixes(blocks []Block, rules RenderRules) []string {
	var out []string
	var sent strings.Builder
	for _, msg := range RenderMessages(blocks, rules) {
		sent.WriteString("<" + msg.Role + ">")
		for _, end := range msg.CacheBreaks {
			out = append(out, sent.String()+msg.Content[:end])
		}
		sent.WriteString(msg.Content)
	}
	return out
}

func TestRenderMessagesCacheBreakOffsets(t *testing.T) {
	msgs := RenderMessages([]Block{
		{Role: "system", Text: "a", cacheBreak: true},
		{Role: "system", Text: "bb", cacheBreak: true},
		{Role: "system", Text: "volatile"},
		{Role: "user", Text: "turn"},
		{Role: "user", Text: " ", cacheBreak: true},
		{Role: "system", Text: "tail"},
	}, RenderRules{})
	want := []Message{
		{Role: "system", Content: "a\n\nbb\n\nvolatile", CacheBreaks: []int{1, 5}},
		{Role: "user", Content: "turn", CacheBreaks: []int{4}},
		{Role: "system", Content: "tail"},
	}
	if !reflect.DeepEqual(msgs, want) {
		t.Fatalf("messages = %+v, want %+v", msgs, want)
	}
}

func TestScenePayloadCacheBreaks(t *testing.T) {
	eng := newEngineForTest(newTestClock(), func() float64 { return 0.5 })
	src := &memSource{snap: richSnapshot()}
	ctx := context.Background()
	req := warmSceneRequest(testConn(4000))
	payload, err := eng.Pull(ctx, src, req)
	if err != nil {
		t.Fatalf("Pull: %v", err)
	}
	if payload.Breakpoints != (BreakpointPolicy{Mode: "auto", TTL: "5m"}) {
		t.Fatalf("policy = %+v", payload.Breakpoints)
	}
	got := cachedPrefixes(payload.Blocks, RenderRules{})
	if len(got) != 4 {
		t.Fatalf("breaks = %d, want instructions, static, prefix, rolling: %q", len(got), got)
	}
	if strings.Contains(got[0], "Lore text.") || !strings.Contains(got[0], "Card rules") {
		t.Fatalf("instruction prefix = %q", got[0])
	}
	if strings.Contains(got[1], "row1") || !strings.HasSuffix(got[1], "Lore text.") {
		t.Fatalf("static prefix = %q", got[1])
	}
	if !strings.HasSuffix(got[3], "row6") {
		t.Fatalf("rolling prefix must end with the last turn: %q", got[3])
	}
	for _, prefix := range got {
		if strings.Contains(prefix, "Card post") || strings.Contains(prefix, "hp") {
			t.Fatalf("cached prefix covers the volatile tail: %q", prefix)
		}
	}

	// A keepalive refresh and probe must address the same cache entries.
	warm, err := eng.WarmSnapshot(ctx, src, req)
	if err != nil {
		t.Fatalf("WarmSnapshot: %v", err)
	}
	if refresh := cachedPrefixes(warm.PrefixBlocks, RenderRules{}); !reflect.DeepEqual(refresh, got[:3]) {
		t.Fatalf("refresh prefixes\n got %q\nwant %q", refresh, got[:3])
	}
	if probe := cachedPrefixes(warm.BaseBlocks, RenderRules{}); !reflect.DeepEqual(probe, got[:2]) {
		t.Fatalf("probe prefixes\n got %q\nwant %q", probe, got[:2])
	}
	if warm.Breakpoints != payload.Breakpoints {
		t.Fatalf("warm policy = %+v, want %+v", warm.Breakpoints, payload.Breakpoints)
	}
}

func TestCacheBreaksDoNotChangePrefixHash(t *testing.T) {
	blocks := []Block{{Section: SectionStatic, Text: "a"}, {Section: SectionStatic, Text: "b"}}
	if got, want := hashBlockSequence(markCacheBreak(blocks), "r"), hashBlockSequence(blocks, "r"); got != want {
		t.Fatalf("hash = %q, want %q", got, want)
	}
	if blocks[1].cacheBreak {
		t.Fatal("markCacheBreak changed its input")
	}
}

func TestTransientLoreDropsRollingCacheBreak(t *testing.T) {
	snap := richSnapshot()
	entry := alwaysOnLore("tr", "Mood", "Transient lore.")
	entry.Transient = true
	snap.ChatLore = []lore.Entry{entry}
	eng := newEngineForTest(newTestClock(), func() float64 { return 0.5 })
	payload, err := eng.Pull(context.Background(), &memSource{snap: snap}, warmSceneRequest(testConn(4000)))
	if err != nil {
		t.Fatalf("Pull: %v", err)
	}
	if !hasBlockText(payload.Blocks, "Transient lore.") {
		t.Fatal("fixture produced no transient lore")
	}
	for _, prefix := range cachedPrefixes(payload.Blocks, RenderRules{}) {
		if strings.Contains(prefix, "Transient lore.") {
			t.Fatalf("cached prefix covers transient lore: %q", prefix)
		}
	}
}
