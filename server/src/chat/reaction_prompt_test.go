package chat

import (
	"strings"
	"testing"

	"chronicles-decree/server/src/scroll"
)

// GEN-08 golden tests: every reaction layout is pinned before any further
// builder consolidation. The shared reactionPlan owns the assembly; these
// cases assert the exact block order and the shared wrapping rules.

func blockKey(block scroll.Block) string {
	return string(block.Source) + "|" + block.Name
}

func blockKeys(blocks []scroll.Block) []string {
	out := make([]string, 0, len(blocks))
	for _, block := range blocks {
		out = append(out, blockKey(block))
	}
	return out
}

func sameStrings(a, b []string) bool {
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

func reactionFixtures() (prefix, state, turns, lore, profile, posts []scroll.Block, active, member, example *scroll.Block) {
	prefix = []scroll.Block{{Section: scroll.SectionStatic, Source: scroll.SourceCardInstruction, Name: "prefix", Text: "P"}}
	state = []scroll.Block{{Section: scroll.SectionVolatile, Source: scroll.SourceState, Name: "state", Text: "S"}}
	turns = []scroll.Block{{Section: scroll.SectionVolatile, Source: scroll.SourceChatTurn, Name: "turn", Text: "T"}}
	lore = []scroll.Block{{Section: scroll.SectionScroll, Source: scroll.SourceLorebookBaked, Name: "lore", Text: "L"}}
	profile = []scroll.Block{{Section: scroll.SectionVolatile, Source: scroll.SourcePartyPrompt, Name: "profile", Text: "P2"}}
	posts = []scroll.Block{{Section: scroll.SectionVolatile, Source: scroll.SourceCardPostInstruction, Name: "post", Text: "C"}}
	active = &scroll.Block{Section: scroll.SectionVolatile, Source: scroll.SourceCharacterInfo, Name: "active", Text: "A"}
	member = &scroll.Block{Section: scroll.SectionVolatile, Source: scroll.SourceCharacterInfo, Name: "member", Text: "M"}
	example = &scroll.Block{Section: scroll.SectionVolatile, Source: scroll.SourcePartyPrompt, Name: "example", Text: "E"}
	return
}

func TestReactionPlanGoldenBlockOrder(t *testing.T) {
	t.Parallel()
	prefix, state, turns, lore, profile, posts, active, member, example := reactionFixtures()

	cases := []struct {
		name string
		plan reactionPlan
		want []string
	}{
		{
			name: "universe user",
			plan: reactionPlan{
				layout: layoutUniverseUser,
				prefix: prefix, state: state, activeInfo: active,
				wrappedTurns: turns, postInstructions: posts,
				notice: "note", partyPost: "party post",
				final: "fin", finalName: "final",
			},
			want: []string{
				"card-instruction|prefix", "state|state", "character-info|active",
				"chat-turn|turn", "deferred-party|deferred-party",
				"universe-prompt|party-post", "card-post-instruction|post",
				"final-instruction|final",
			},
		},
		{
			name: "universe party",
			plan: reactionPlan{
				layout: layoutUniverseParty,
				prefix: prefix, state: state, turns: turns, memberInfo: member,
				mainReply: " main ", reactions: "react", reactionHeader: "<h>", reactionFooter: "</h>",
				pacing: "pace", post: "post", postName: "party",
				final: "fin", finalName: "party-final",
			},
			want: []string{
				"card-instruction|prefix", "state|state", "character-info|member",
				"chat-turn|turn", "transient-turn|main", "party-reaction|party",
				"universe-prompt|party-pacing", "universe-prompt|party",
				"final-instruction|party-final",
			},
		},
		{
			name: "universe short",
			plan: reactionPlan{
				layout: layoutUniverseShort,
				lore:   lore, state: state, turns: turns, memberInfo: member,
				mainReply: "main", reactions: "react", reactionHeader: "", reactionFooter: "",
				pacing: "pace", post: "post", postName: "party",
				final: "fin", finalName: "party-final",
			},
			want: []string{
				"lorebook-baked|lore", "character-info|member", "state|state",
				"chat-turn|turn", "transient-turn|main", "party-reaction|party",
				"universe-prompt|party-pacing", "universe-prompt|party",
				"final-instruction|party-final",
			},
		},
		{
			name: "party piggyback",
			plan: reactionPlan{
				layout: layoutPartyPiggyback,
				prefix: prefix, state: state, turns: turns, profile: profile,
				activeInfo: active, memberInfo: member, example: example,
				mainReply: "main", pre: "pre", post: "post",
			},
			want: []string{
				"card-instruction|prefix", "state|state", "character-info|active",
				"party-prompt|profile", "chat-turn|turn", "transient-turn|main",
				"party-prompt|party-pre", "party-prompt|example",
				"character-info|member", "party-prompt|party-post",
			},
		},
		{
			name: "party short",
			plan: reactionPlan{
				layout: layoutPartyShort,
				lore:   lore, profile: profile, turns: turns, memberInfo: member,
				example: example, mainReply: "main", pre: "pre", post: "post",
			},
			want: []string{
				"party-prompt|party-pre", "party-prompt|example", "lorebook-baked|lore",
				"party-prompt|profile", "character-info|member",
				"chat-turn|turn", "transient-turn|main", "party-prompt|party-post",
			},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := tc.plan.blocks()
			if keys := blockKeys(got); !sameStrings(keys, tc.want) {
				t.Fatalf("block order:\n got %v\nwant %v", keys, tc.want)
			}
		})
	}
}

func TestReactionPlanSharedWrapping(t *testing.T) {
	t.Parallel()
	prefix, state, turns, lore, profile, _, active, member, example := reactionFixtures()
	plan := reactionPlan{
		layout: layoutUniverseParty,
		prefix: prefix, state: state, turns: turns, memberInfo: member,
		mainReply: "  main reply  ", reactions: "r1\nr2", reactionHeader: "<h>", reactionFooter: "</h>",
		pacing: "  pace  ", post: "  post  ", postName: "party", final: "  final  ", finalName: "party-final",
	}
	blocks := plan.blocks()
	text := map[string]string{}
	for _, block := range blocks {
		text[blockKey(block)] = block.Text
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
	short := reactionPlan{layout: layoutPartyShort}
	if len(short.blocks()) != 0 {
		t.Fatalf("empty party short plan produced %v", blockKeys(short.blocks()))
	}
	optional := reactionPlan{
		layout: layoutPartyPiggyback,
		prefix: prefix, lore: lore, profile: profile, example: example,
		activeInfo: active, memberInfo: member,
	}
	for _, block := range optional.blocks() {
		if strings.TrimSpace(block.Text) == "" {
			t.Fatalf("empty block %s", blockKey(block))
		}
	}
}
