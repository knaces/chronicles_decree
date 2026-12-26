# Low-priority quirks

Cause and effect unknown or unconfirmed; consider investigating later. Do not change the code for them before that.

| Quirk | What the code shows | User's comment (2026-12-26) |
|---|---|---|
| `requires_prompt_cache_key` in `server/defaults/configs/cache.jsonc` and the connection cache override | Parsed and merged, but nothing acts on it (`cachekeep.Capabilities.RequiresPromptCacheKeyEnabled` has no caller). Set only for `mimo-hybrid`. | Does not make sense as a normal setting. |
| `extensions.Manager.Set` reads the record again after a failed write | The read, check and write share one write transaction, so the second read may never find a different record. | None. |
| `ScrollEngine.RecordResponse` accepts a loose key match | Without an exact entry it fills in empty key parts, then takes a single matching entry. Both production callers pass a full key from `ResolveEntryKey`. | Maybe related to the scroll system's cache id. |
| Party planning values that may never differ | `mergeStagePlan` (`generation/phases.go`) copies role, author, member, origin and meta over a plan that mostly holds the same values; the universe author does differ. `ProfilePlan.Notice`, `PartyPost` and `ActiveInfo` (`scroll/profile.go`) are placed in the prompt but never filled. | Assumes they are hard-coded; asks what they are for. |
| `compressCandidate` (`space/compress_worker.go`) loops over engines but stops at the first usable one | Its comment documents this: a failed engine does not fall through to the next. | Sounds normal for a background system. |
| `backup.RestoreFailure` accepts a text timestamp | The server writes only milliseconds; the time is only shown in the startup error. | Probably old code. |
| Real-server test "a message waiting during a restore becomes text again and is not sent" (`ui/nuxtui/tests/real-smoke.spec.ts`) failed once | The message box was not found within 15 s while the browser suite ran at the same time. It then passed 14 of 14 repeats (4 alone, 10 beside the unit tests). Cause not found. | None. |
