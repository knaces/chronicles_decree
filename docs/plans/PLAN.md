# Active plans

## Active
- [ui-shell-ux.md](ui-shell-ux.md) -- nuxtui shell/settings remediation: all phases landed, full verify exit 0. Open user decisions: New-chat quick-action placement, visual confirmation of row alignment, editor width normalization (minor).

- [ui-vendor-layout.md](ui-vendor-layout.md) - vendor-first UI design and dependency-ordered roadmap; S1-S8 implemented; S1-S6 rendered gates closed; S7a/S7b pass; S8 browser smoke 13/14 (S7c stale restore assertion corrected, not re-rendered) plus manual rendered pass; remaining S7c/S8 visual items pending.

## Designed, in build order

1. [retrieval.md](retrieval.md) - recall old turns by keyword first, then vectors, lore by meaning, web search. Phase 1 is on the server; vectors are a low-priority option.

## Later, not scheduled

- [prompt-cache-tail.md](prompt-cache-tail.md) -- cache measurements and a planned tail break; roleplay experience comes before caching.

## Low-priority quirks

Cause and effect unknown or unconfirmed; consider investigating later. Do not change the code for them before that.

| Quirk | What the code shows | User's comment (2026-12-26) |
|---|---|---|
| `requires_prompt_cache_key` in `server/defaults/configs/cache.jsonc` and the connection cache override | Parsed and merged, but nothing acts on it (`cachekeep.Capabilities.RequiresPromptCacheKeyEnabled` has no caller). Set only for `mimo-hybrid`. | Does not make sense as a normal setting. |
| `extensions.Manager.Set` reads the record again after a failed write | The read, check and write share one write transaction, so the second read may never find a different record. | None. |
| `ScrollEngine.RecordResponse` accepts a loose key match | Without an exact entry it fills in empty key parts, then takes a single matching entry. Both production callers pass a full key from `ResolveEntryKey`. | Maybe related to the scroll system's cache id. |
| Party planning values that may never differ | `mergeStagePlan` (`generation/phases.go`) copies role, author, member, origin and meta over a plan that mostly holds the same values; the universe author does differ. `ProfilePlan.Notice`, `PartyPost` and `ActiveInfo` (`scroll/profile.go`) are placed in the prompt but never filled. | Assumes they are hard-coded; asks what they are for. |
| `compressCandidate` (`space/compress_worker.go`) loops over engines but stops at the first usable one | Its comment documents this: a failed engine does not fall through to the next. | Sounds normal for a background system. |
| `backup.RestoreFailure` accepts a text timestamp | The server writes only milliseconds; the time is only shown in the startup error. | Probably old code. |

Open issues and unscheduled backlog: [backlog.md](backlog.md) -- authoritative list; evaluate with Active plans for next-work recommendations.
