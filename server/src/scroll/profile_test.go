package scroll_test

import (
	"context"
	"testing"

	"chronicles-decree/server/src/scroll"
)

func profileBlockKey(block scroll.Block) string {
	return string(block.Source) + "|" + block.Name
}

// assistantMain is the fixture's assistant main seam: one transient main block
// built through the package constructor.
func assistantMain(text string) []scroll.Block {
	if block := scroll.MainBlock("assistant", text); block != nil {
		return []scroll.Block{*block}
	}
	return nil
}

func profileBlockKeys(blocks []scroll.Block) []string {
	out := make([]string, 0, len(blocks))
	for _, block := range blocks {
		out = append(out, profileBlockKey(block))
	}
	return out
}

func sameProfileKeys(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func profileFixtures() (prefix, turns, lore, profile, posts []scroll.Block, active, member, example *scroll.Block) {
	prefix = []scroll.Block{{Section: scroll.SectionStatic, Source: scroll.SourceCardInstruction, Name: "prefix", Text: "P"}}
	turns = []scroll.Block{{Section: scroll.SectionVolatile, Source: scroll.SourceChatTurn, Name: "turn", Text: "T"}}
	lore = []scroll.Block{{Section: scroll.SectionScroll, Source: scroll.SourceLorebookBaked, Name: "lore", Text: "L"}}
	profile = []scroll.Block{{Section: scroll.SectionVolatile, Source: scroll.SourcePartyPrompt, Name: "profile", Text: "P2"}}
	posts = []scroll.Block{{Section: scroll.SectionVolatile, Source: scroll.SourceCardPostInstruction, Name: "post", Text: "C"}}
	active = &scroll.Block{Section: scroll.SectionVolatile, Source: scroll.SourceCharacterInfo, Name: "active", Text: "A"}
	member = &scroll.Block{Section: scroll.SectionVolatile, Source: scroll.SourceCharacterInfo, Name: "member", Text: "M"}
	example = &scroll.Block{Section: scroll.SectionVolatile, Source: scroll.SourcePartyPrompt, Name: "example", Text: "E"}
	return
}

// TestProfileGoldenBlockOrder pins every engine-built profile order. The order
// is the KV-cache contract; chat only fills semantic pieces.
func TestProfileGoldenBlockOrder(t *testing.T) {
	t.Parallel()
	prefix, turns, lore, profile, posts, active, member, example := profileFixtures()

	cases := []struct {
		name string
		plan scroll.ProfilePlan
		want []string
	}{
		{
			name: "scene",
			plan: scroll.ProfilePlan{
				Kind:   scroll.ProfileScene,
				Prefix: prefix, ActiveInfo: active,
				WrappedTurns: turns, PostInstructions: posts,
				Notice: "note", PartyPost: "party post",
				Final: "fin", FinalName: "final",
			},
			want: []string{
				"card-instruction|prefix", "character-info|active",
				"chat-turn|turn", "deferred-party|deferred-party",
				"universe-prompt|party-post", "card-post-instruction|post",
				"final-instruction|final",
			},
		},
		{
			name: "universe party",
			plan: scroll.ProfilePlan{
				Kind:   scroll.ProfileUniverseParty,
				Prefix: prefix, Turns: turns, MemberInfo: member,
				Main: assistantMain(" main "), Reactions: "react", ReactionHeader: "<h>", ReactionFooter: "</h>",
				Pacing: "pace", Post: "post", PostName: "party",
				Final: "fin", FinalName: "party-final",
			},
			want: []string{
				"card-instruction|prefix", "character-info|member",
				"chat-turn|turn", "transient-turn|main", "party-reaction|party",
				"universe-prompt|party-pacing", "universe-prompt|party",
				"final-instruction|party-final",
			},
		},
		{
			name: "universe short",
			plan: scroll.ProfilePlan{
				Kind: scroll.ProfileUniverseShort,
				Lore: lore, Turns: turns, MemberInfo: member,
				Main: assistantMain("main"), Reactions: "react", ReactionHeader: "", ReactionFooter: "",
				Pacing: "pace", Post: "post", PostName: "party",
				Final: "fin", FinalName: "party-final",
			},
			want: []string{
				"lorebook-baked|lore", "character-info|member",
				"chat-turn|turn", "transient-turn|main", "party-reaction|party",
				"universe-prompt|party-pacing", "universe-prompt|party",
				"final-instruction|party-final",
			},
		},
		{
			name: "party piggyback",
			plan: scroll.ProfilePlan{
				Kind:   scroll.ProfilePartyPiggyback,
				Prefix: prefix, Turns: turns, Profile: profile,
				ActiveInfo: active, MemberInfo: member, Example: example,
				Main: assistantMain("main"), Pre: "pre", Post: "post",
			},
			want: []string{
				"card-instruction|prefix", "character-info|active",
				"party-prompt|profile", "chat-turn|turn", "transient-turn|main",
				"party-prompt|party-pre", "party-prompt|example",
				"character-info|member", "party-prompt|party-post",
			},
		},
		{
			name: "party short",
			plan: scroll.ProfilePlan{
				Kind: scroll.ProfilePartyShort,
				Lore: lore, Profile: profile, Turns: turns, MemberInfo: member,
				Example: example, Main: assistantMain("main"), Pre: "pre", Post: "post",
			},
			want: []string{
				"party-prompt|party-pre", "party-prompt|example", "lorebook-baked|lore",
				"party-prompt|profile", "character-info|member",
				"chat-turn|turn", "transient-turn|main", "party-prompt|party-post",
			},
		},
		{
			name: "image textgen",
			plan: scroll.ProfilePlan{
				Kind: scroll.ProfileImageTextgen,
				Pre:  "pre", Style: "style", Scenario: "scene",
				Turns: turns, Focus: "focus",
			},
			want: []string{
				"image-prompt|image-pre", "image-prompt|image-style",
				"image-prompt|image-scenario", "chat-turn|turn",
				"image-prompt|image-focus",
			},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := tc.plan.Blocks()
			if keys := profileBlockKeys(got); !sameProfileKeys(keys, tc.want) {
				t.Fatalf("block order:\n got %v\nwant %v", keys, tc.want)
			}
		})
	}
}

// TestProfileSharedWrapping pins the common tail helpers.
func TestProfileSharedWrapping(t *testing.T) {
	t.Parallel()
	prefix, turns, _, profile, _, active, member, example := profileFixtures()
	plan := scroll.ProfilePlan{
		Kind:   scroll.ProfileUniverseParty,
		Prefix: prefix, Turns: turns, MemberInfo: member,
		Main: assistantMain("  main reply  "), Reactions: "r1\nr2", ReactionHeader: "<h>", ReactionFooter: "</h>",
		Pacing: "  pace  ", Post: "  post  ", PostName: "party", Final: "  final  ", FinalName: "party-final",
	}
	blocks := plan.Blocks()
	text := map[string]string{}
	for _, block := range blocks {
		text[profileBlockKey(block)] = block.Text
	}
	if got := text["transient-turn|main"]; got != "main reply" {
		t.Fatalf("main reply = %q", got)
	}
	if got := text["party-reaction|party"]; got != "<h>\nr1\nr2\n</h>" {
		t.Fatalf("reactions = %q", got)
	}
	if got := text["universe-prompt|party-pacing"]; got != "pace" {
		t.Fatalf("pacing = %q", got)
	}
	if got := text["universe-prompt|party"]; got != "post" {
		t.Fatalf("post = %q", got)
	}
	if got := text["final-instruction|party-final"]; got != "final" {
		t.Fatalf("final = %q", got)
	}

	// Empty optional pieces never produce empty blocks.
	short := scroll.ProfilePlan{Kind: scroll.ProfilePartyShort}
	if len(short.Blocks()) != 0 {
		t.Fatalf("empty party short plan produced %v", profileBlockKeys(short.Blocks()))
	}
	optional := scroll.ProfilePlan{
		Kind:   scroll.ProfilePartyPiggyback,
		Prefix: prefix, Profile: profile, Example: example,
		ActiveInfo: active, MemberInfo: member,
	}
	for _, block := range optional.Blocks() {
		if block.Text == "" {
			t.Fatalf("empty block %s", profileBlockKey(block))
		}
	}
}

// TestShortProfileHashesOnlyStableBlocks pins the D-135 hash boundary:
// history/current-reply tails are volatile, while the leading short blocks
// split the prefix.
func TestShortProfileHashesOnlyStableBlocks(t *testing.T) {
	t.Parallel()
	_, turns, lore, profile, _, _, member, example := profileFixtures()
	turn2 := turns[0]
	turn2.Text = "T2"

	base := scroll.ProfilePlan{
		Kind: scroll.ProfilePartyShort,
		Pre:  "pre", Example: example, Lore: lore, Profile: profile,
		MemberInfo: member, Turns: turns, Main: assistantMain("main"), Post: "post",
		TrimPrefix: 5, HashPrefix: 5,
	}
	one := scroll.BuildProfile(base, scroll.ProfileOptions{})
	more := base
	more.Turns = []scroll.Block{turns[0], turn2}
	more.Main = assistantMain("another reply")
	two := scroll.BuildProfile(more, scroll.ProfileOptions{})
	if one.PrefixHash == "" || one.PrefixHash != two.PrefixHash {
		t.Fatalf("volatile tail split the short prefix: %q vs %q", one.PrefixHash, two.PrefixHash)
	}
	if one.TotalTokens == two.TotalTokens {
		t.Fatal("token total did not follow the volatile tail")
	}

	changed := base
	changed.Lore = []scroll.Block{{Section: scroll.SectionScroll, Source: scroll.SourceLorebookBaked, Name: "lore", Text: "changed"}}
	three := scroll.BuildProfile(changed, scroll.ProfileOptions{})
	if three.PrefixHash == one.PrefixHash {
		t.Fatal("stable lore edit kept the short prefix")
	}
}

// TestImageProfileHashesFixedBlocks pins the image-textgen boundary: pre,
// style, and scenario are stable; history and focus are volatile.
func TestImageProfileHashesFixedBlocks(t *testing.T) {
	t.Parallel()
	_, turns, _, _, _, _, _, _ := profileFixtures()
	plan := scroll.ProfilePlan{
		Kind: scroll.ProfileImageTextgen,
		Pre:  "pre", Style: "style", Scenario: "scene",
		Turns: turns, Focus: "focus",
		TrimPrefix: 3, HashPrefix: 3,
	}
	one := scroll.BuildProfile(plan, scroll.ProfileOptions{})
	more := plan
	more.Turns = append(append([]scroll.Block{}, turns...), turns[0])
	more.Focus = "another focus"
	two := scroll.BuildProfile(more, scroll.ProfileOptions{})
	if one.PrefixHash == "" || one.PrefixHash != two.PrefixHash {
		t.Fatalf("volatile image tail split the prefix: %q vs %q", one.PrefixHash, two.PrefixHash)
	}
	changed := plan
	changed.Style = "another style"
	three := scroll.BuildProfile(changed, scroll.ProfileOptions{})
	if three.PrefixHash == one.PrefixHash {
		t.Fatal("style edit kept the image prefix")
	}
}

// TestBuildProfileFillsTokensAndGatesResponseID pins the token fill and the
// stored-prefix gate.
func TestBuildProfileFillsTokensAndGatesResponseID(t *testing.T) {
	t.Parallel()
	_, turns, lore, profile, _, _, member, _ := profileFixtures()
	plan := scroll.ProfilePlan{
		Kind: scroll.ProfilePartyShort,
		Lore: lore, Profile: profile, MemberInfo: member, Turns: turns,
		TrimPrefix: 3, HashPrefix: 3,
	}
	first := scroll.BuildProfile(plan, scroll.ProfileOptions{})
	if first.TotalTokens == 0 {
		t.Fatal("tokens were not filled")
	}
	for _, b := range first.Blocks {
		if b.Text != "" && b.Tokens == 0 {
			t.Fatalf("block %s has no token count", profileBlockKey(b))
		}
	}
	reused := scroll.BuildProfile(plan, scroll.ProfileOptions{
		StoredPrefixHash: first.PrefixHash, StoredResponseID: "resp-1",
		StoredMainKey: first.MainKey,
	})
	if reused.PreviousResponseID != "resp-1" {
		t.Fatalf("matching prefix did not reuse the id: %q", reused.PreviousResponseID)
	}
	dropped := scroll.BuildProfile(plan, scroll.ProfileOptions{
		StoredPrefixHash: "other", StoredResponseID: "resp-1",
		StoredMainKey: first.MainKey,
	})
	if dropped.PreviousResponseID != "" {
		t.Fatalf("changed prefix reused the id: %q", dropped.PreviousResponseID)
	}
	// A new newest message keeps the prefix but must not continue the cached
	// transcript: the main key is the second gate.
	other := plan
	other.MainRef = scroll.Main{Kind: scroll.MainTurnRefs, TurnIDs: []int64{7}}
	remained := scroll.BuildProfile(other, scroll.ProfileOptions{
		StoredPrefixHash: first.PrefixHash, StoredResponseID: "resp-1",
		StoredMainKey: first.MainKey,
	})
	if remained.PrefixHash != first.PrefixHash {
		t.Fatal("main reference changed the prefix hash")
	}
	if remained.PreviousResponseID != "" {
		t.Fatalf("new main reused the stored id: %q", remained.PreviousResponseID)
	}
}

// TestBuildProfileTrimsAndRecounts pins that trimming happens before the
// reported total, so the preview and token math describe the sent blocks.
func TestBuildProfileTrimsAndRecounts(t *testing.T) {
	t.Parallel()
	lore := []scroll.Block{{Section: scroll.SectionScroll, Source: scroll.SourceLorebookBaked, Name: "lore", Text: "stable lore"}}
	var turns []scroll.Block
	for i := 0; i < 4; i++ {
		turns = append(turns, scroll.Block{
			Section: scroll.SectionVolatile, Source: scroll.SourceChatTurn,
			Name: "turn", Text: "history", Tokens: 10,
		})
	}
	plan := scroll.ProfilePlan{
		Kind: scroll.ProfilePartyShort, Lore: lore, Turns: turns,
		TrimPrefix: 1, HashPrefix: 1, MaxWindow: 25,
	}
	payload := scroll.BuildProfile(plan, scroll.ProfileOptions{
		Count: func(string) int { return 10 },
	})
	if len(payload.Blocks) >= len(turns)+len(lore) {
		t.Fatalf("no history was trimmed: %d blocks", len(payload.Blocks))
	}
	total := 0
	for _, b := range payload.Blocks {
		total += b.Tokens
	}
	if payload.TotalTokens != total {
		t.Fatalf("total = %d, blocks sum = %d", payload.TotalTokens, total)
	}
	if payload.TotalTokens > plan.MaxWindow {
		t.Fatalf("total = %d exceeds the window %d", payload.TotalTokens, plan.MaxWindow)
	}
}

// TestSceneAndPiggybackShareCacheKeyNotResponseID pins the D-135 phase-3
// boundary: the base prefix keeps one provider cache key, but scene and party
// piggyback store response ids on separate entries.
func TestSceneAndPiggybackShareCacheKeyNotResponseID(t *testing.T) {
	t.Parallel()
	m, _, chatID := newStack(t)
	ctx := context.Background()
	prefix := []scroll.Block{{Section: scroll.SectionStatic, Source: scroll.SourceCardInstruction, Name: "prefix", Text: "P", Tokens: 1}}
	scene := scroll.ProfilePlan{
		Kind: scroll.ProfileScene, Surface: "",
		Prefix: prefix, BasePrefixHash: "base-prefix", TrimPrefix: 1,
	}
	piggy := scroll.ProfilePlan{
		Kind:   scroll.ProfilePartyPiggyback,
		Prefix: prefix, BasePrefixHash: "base-prefix", TrimPrefix: 1,
	}
	scenePayload, err := m.RenderProfile(ctx, chatID, 0, scene)
	if err != nil {
		t.Fatalf("RenderProfile scene: %v", err)
	}
	piggyPayload, err := m.RenderProfile(ctx, chatID, 0, piggy)
	if err != nil {
		t.Fatalf("RenderProfile piggyback: %v", err)
	}
	if scenePayload.PrefixHash != "base-prefix" || piggyPayload.PrefixHash != "base-prefix" {
		t.Fatalf("base prefix changed: %q / %q", scenePayload.PrefixHash, piggyPayload.PrefixHash)
	}
	if scenePayload.PromptCacheKey == "" || scenePayload.PromptCacheKey != piggyPayload.PromptCacheKey {
		t.Fatalf("same prefix did not share the cache key: %q vs %q", scenePayload.PromptCacheKey, piggyPayload.PromptCacheKey)
	}

	m.SetResponseID(ctx, chatID, scroll.Window{Surface: "user", Profile: scroll.ProfileScene}, "resp-scene")
	m.SetResponseID(ctx, chatID, scroll.Window{Surface: "party", Profile: scroll.ProfilePartyPiggyback}, "resp-party")
	scene2, _ := m.RenderProfile(ctx, chatID, 0, scene)
	piggy2, _ := m.RenderProfile(ctx, chatID, 0, piggy)
	if scene2.PreviousResponseID != "resp-scene" {
		t.Fatalf("scene id = %q", scene2.PreviousResponseID)
	}
	if piggy2.PreviousResponseID != "resp-party" {
		t.Fatalf("piggyback id = %q", piggy2.PreviousResponseID)
	}
}
