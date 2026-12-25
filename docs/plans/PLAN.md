# Active plans

## Active
- [ui-shell-ux.md](ui-shell-ux.md) -- nuxtui shell/settings remediation: all phases landed, full verify exit 0. Open user decisions: New-chat quick-action placement, visual confirmation of row alignment, editor width normalization (minor).

- [ui-vendor-layout.md](ui-vendor-layout.md) - vendor-first UI design and dependency-ordered roadmap; S1-S8 implemented; S1-S6 rendered gates closed; S7a/S7b pass; S8 browser smoke 13/14 (S7c stale restore assertion corrected, not re-rendered) plus manual rendered pass; remaining S7c/S8 visual items pending.

## Designed, in build order

1. [retrieval.md](retrieval.md) - recall old turns by keyword first, then vectors, lore by meaning, web search. Phase 1 is on the server; vectors are a low-priority option.

## Later, not scheduled: prompt cache and the changing tail

Priority set by the user: roleplay experience first, then caching. Today's layout stays: one copy of the post instructions and final instruction, fresh next to the newest message on every turn, no outdated or repeated copies in the prompt.

Measured 2026-12-25 with deepseek-v4.1-flash on NanoGPT and the Tavern card. DeepSeek reuses whole stored prefix units, so text that moves each turn costs more there than with a plain longest-prefix cache. Share of input read from cache after the first turn, short chats only:

| Layout | Cached | Note |
|---|---|---|
| Today, 8 and 12 turns | 60-63% | reads trail about two replies; grows with the chat |
| Instructions kept where sent, again every 4th reply | 88-90% | instructions up to three replies back; 12 turns cost about $0.0006 less |
| Only one copy, moved every 4th reply (real app) | 71% | each move resends the turns since the last one |

Possible later step for the whole tail (the user's cadence from another project): only append for two or three turns, then make one planned tail break that reorganizes. It is harder here because the model reads whatever stays behind, so it must not leave duplicate or outdated text.

Open issues and unscheduled backlog: [backlog.md](backlog.md) -- authoritative list; evaluate with Active plans for next-work recommendations.
