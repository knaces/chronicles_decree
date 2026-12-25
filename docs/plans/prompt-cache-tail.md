# Prompt cache and the changing tail (later, not scheduled)

Priority set by the user: roleplay experience first, then caching. Today's layout stays: one copy of the post instructions and final instruction, fresh next to the newest message on every turn, no outdated or repeated copies in the prompt.

Measured 2026-12-25 with deepseek-v4.1-flash on NanoGPT and the Tavern card. DeepSeek reuses whole stored prefix units, so text that moves each turn costs more there than with a plain longest-prefix cache. Share of input read from cache after the first turn, short chats only:

| Layout | Cached | Note |
|---|---|---|
| Today, 8 and 12 turns | 60-63% | reads trail about two replies; grows with the chat |
| Instructions kept where sent, again every 4th reply | 88-90% | instructions up to three replies back; 12 turns cost about $0.0006 less |
| Only one copy, moved every 4th reply (real app) | 71% | each move resends the turns since the last one |

Possible later step for the whole tail (the user's cadence from another project): only append for two or three turns, then make one planned tail break that reorganizes. It is harder here because the model reads whatever stays behind, so it must not leave duplicate or outdated text.
