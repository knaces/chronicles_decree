# Source audit - 2026-11-23b (runtime + static)

Focused defect hunt after the D-115/D-125/D-126 wave. **No product code was
changed by this audit.** Unlike the 2026-11-23 pass (party/prompt focused, no
re-verification of the 2026-11-22 audit), this one starts from a green gate run,
exercises the real server against a live provider, and reads every touched
subsystem for behavioural defects. Findings are bugs or contradictions between
code and pinned documentation; no architecture rewrites are proposed.

## Method

| Step | Result |
|---|---|
| `go build ./...` / `go vet ./...` / `go test ./...` | green (all packages) |
| `golangci-lint run` | 0 issues |
| `npm test` | 114 files / 612 tests green |
| `npm run build` (tsc + vite) | green |
| `scripts/docs.ps1 -Check` | up to date |
| Live server | packaged `builds/windows-amd64` v0.1.0-72-ga10fefc, throwaway data dir, NanoGPT |
| Live models | `deepseek/deepseek-v4.1-flash`, `z-ai/glm-5.3-flash`, `z-image-turbo` |
| Static sweep | chat pipeline, scroll/lore/settings, storage/backup/auth, providers/pools, WebUI |

## Live verification: what actually worked

These were driven through the real HTTP API and the real browser UI, not mocks.

| Flow | Evidence |
|---|---|
| Streaming main reply | 19 `delta` frames → `done` → committed assistant turn (891 chars) |
| Draft group + auto-commit | `main` + `party:1` + `party:2` + `universe:1` drafts, then committed as ordered turns |
| Party generation | Ada and Sherlock both produced attributed `origin=party` turns; grouped universe reaction followed them |
| Two-step image | textgen (DeepSeek) wrote a context-derived prompt → `z-image-turbo` returned a valid 1024x1024 JPEG (483 KB) |
| Raw image | `/image raw` path returned a valid image in ~9 s, final `position=3000` |
| Model catalog | 273 chat models listed for NanoGPT; `deepseek/deepseek-v4.1-flash` and `z-ai/glm-5.3-flash` both present despite `category: "More"` (modality wins) |
| Server compression | history rows 5,6,8 show `compressed` badges from the Go heuristic while the companion was not ready |
| Budget payload | `INSTRUCT 792 · CT 16 · MRT 227 · LB 425 · R 5.4k · 6.8k/32.8k · simple·middle` |
| UI render | history + inline images + party rail + budget bar + tail all correct, no console errors |

## Live findings

| ID | Finding | Status |
|---|---|---|
| L-01 | The shell shows **"Something failed in this view — ResizeObserver loop completed with undelivered notifications"** during ordinary typing/rendering. `state/error-boundary.ts:33-41` filters cross-origin errors but not the benign ResizeObserver loop notification; it is logged to the terminal and banner-pinned until dismissed. | Reproduced in the browser, confirmed in code |
| L-02 | Companion setup and runtime disagree about the venv (packaged build has no `<exe>/companion/.venv`, so it falls back to system Python 3.13 and logs `not ready`). Recorded as **D-128**; `-companion-setup-check` prints the candidate table that proves it. | Reproduced |
| L-03 | `-listen` + `-port` is rejected only **after** the databases, model catalog, and companion supervisor have started (`main.go`). A usage error should fail before side effects. | Reproduced |
| L-04 | On this machine `py -3.10` launches Python **3.13** (`py -0p` maps both `-V:3.10` and `-V:3.13` to `C:\python\python.exe`), so every `py` candidate in `ResolvePython` reports 3.13 and none is usable. Environment defect, but it explains why the resolver had no supported interpreter and why the log message naming 3.13 was correct. | Verified |
| L-05 | `POST /chats/{id}/images` returns the row with `position: 0` before allocation; the stored/final value is `3000`. Any client that renders the POST response verbatim (instead of waiting for `image_start`/refresh) would insert the card at the top of history. | Observed |

## Server findings

### Provider transport and jobs

| ID | Finding | Why it matters |
|---|---|---|
| A-01 | A stalled provider stream wedges the chat forever: streaming sets `timeout = 0` (`api/kobold.go:102-108`, same shape for OpenAI), the outbound transport sets no `ResponseHeaderTimeout` (`api/transport.go:107-118`), and jobs have no deadline/watchdog (`chat/jobs*.go`). `bufio.Scanner.Scan` blocks, the `(chat,member,type)` target lock and pool slots stay held, `forgetChat` refuses to release the chat. | One hung upstream makes that chat permanently ungeneratable until restart. |
| A-02 | Mid-stream provider errors are swallowed. `readStreaming` (`api/transport.go:345-390`) has no `error` field in its chunk struct; `{"error":{...}}` frames unmarshal into an empty chunk and are `continue`d, and a non-SSE 200 body yields `("", nil)`. The reply pipeline then commits an **empty** draft and reports `done` (blank row details in C-07). `readKoboldStream` (`kobold.go:223-225`) drops unparsable frames the same way, truncating output silently. | A provider failure looks like a successful empty reply; no error code reaches the UI. |
| A-03 | Adaptive pool state is destroyed when a chat closes: `forgetChat` (`chat/jobs_config.go:201-212`) deletes every pool no retained job references, discarding a learned `Memory` and `AdmissionCooldownUntil` that are provider-scoped, so the next job on that key re-hammers a rate-limited upstream at full concurrency. | Undoes the 429/503 protection exactly when the user closes the tab. |
| A-04 | Pool keys split on a **soft** provider selector: `jobs_submit.go:271` always sets `Provider: rc.UpstreamProvider`, while `pools.go:12-23` documents that only a *forced* provider is a separate quota. Two connections with different soft `order` selectors get two pools and can exceed the shared upstream cap. | Concurrency cap is bypassed by a configuration that means "prefer, not require". |
| A-05 | `Retry-After` is ignored when adaptive pools are disabled (`jobs_calls.go:53-73` gated at `:117`): a 429 with `Retry-After: 60` retries after 5 s. With adaptive on, values above `MaxCooldown` (60 s) are truncated. | Still hammers after being told to back off. |
| A-10 | `ChatOptions.Validate` / `ImageOptions.Validate` (`api/types.go:268,391`) have **no production caller**; `validateConfig` only checks that `params.chat` is an object. `temperature: 3`, `top_p: 1.5`, negative `max_tokens` and malformed `request_json` are stored, then fail at generation time (or are silently ignored by `requestBody`). | Invalid configuration fails late and confusingly. |
| A-11 | A stringified `params.chat` (`"{\"temperature\":0.7}"`) silently discards **all** chat options: `json.Unmarshal` fails and `chat/reply.go:229-249` returns a fresh `ChatOptions{Stream:true}`. | The connection quietly generates with provider defaults. |
| A-12 | KoboldCpp diagnostics misreport paths (`providers.go:55-65` says `/chat/completions` + `/models`; the code calls `/api/v1/generate` and `/api/v1/model`), and a frame carrying both `token` and `finish_reason` drops the final token (`kobold.go:227-236`). | Wrong paths in the picker/status and occasional truncated endings. |

### Images

| ID | Finding | Why it matters |
|---|---|---|
| A-06 | Base64 image results are always labelled `image/png` (`image/image.go:135`), while the URL path sniffs (`:199`). MB stored, extension chosen, and served `Content-Type` can all disagree with the bytes; `image_test.go:54` pins the wrong behaviour. | JPEG/WebP from gateways is served as PNG. |
| A-07 | The URL-result SSRF guard checks only the original host (`image.go:167-204`); `client.Do` follows redirects with no `CheckRedirect`, and DNS is resolved twice. A provider-hosted redirect (or rebinding) reaches loopback/LAN/metadata endpoints despite the guard. | Remote provider can pivot the server into the LAN. |
| A-08 | Image rows lose their anchors on the two most common mutations: `storage/drafts.go` `ReopenGroup` deletes committed turns without re-anchoring their images (contrast `chatlog_delete.go:38-53`), and `storage/branch.go:116-150` copies `variant_of` verbatim (an id from the **source** chat) while remapping only `anchor_turn_id`. `branch_test.go:126-129` currently asserts the broken value. | Swipe/regenerate orphans images; branching joins images to an unrelated variant group. |
| A-09 | Native image generation expands a negative *template* but never applies `{{prompt}}` (`chat/image_job.go:71,84` vs `:144` two-step). | Multimodal connections receive a literal template as "avoid". |

### Storage, backup, auth

| ID | Finding | Why it matters |
|---|---|---|
| A-14 | Backup/inspect connections open with no `busy_timeout` (`storage/backup.go:120-127`, `:88-98`), while the live handle deliberately runs `wal_checkpoint(TRUNCATE)` on idle sweep/close. A backup racing the reaper fails instantly with `database is locked`. | An ordinary backup can fail; scheduled runs can produce nothing. |
| A-15 | SQLite pragmas (`foreign_keys`, `busy_timeout`, `synchronous`, cache/mmap) are executed **once** on one pooled connection (`storage/manager.go:404-440`) instead of via the DSN. After `database/sql` discards a connection (modernc returns `ErrBadConn` on interrupted I/O), the replacement has `foreign_keys=OFF`. | Cascades (`users → sessions`, `universe_character`) silently stop working; lock waits become instant errors. |
| A-16 | `DeleteChat` removes the main DB **first** and returns on the first sidecar error (`storage/manager.go:182-187`), leaving unreachable `-wal`/`-shm`; `chat/lifecycle.go:96` discards the media-delete error. | Orphaned files that nothing reclaims. |
| A-17 | `space.Manager.Delete` (`space/space.go:493-516`) closes the store and `RemoveAll`s the profile without the `busy`/`closing` reservation that `CloseIfIdle` uses. | Deleting an account with a live stream closes its DB mid-request and leaves an orphaned directory on Windows. |
| A-18 | Restore accepts a snapshot whose schema is **newer** than the binary: migrations skip `version > current` (`migrations.go:848-861`) and `backup/restore.go` validates only integrity. | A downgraded binary starts against an unknown schema and fails on every query. |
| A-19 | Migration v15's `CREATE TABLE universe_character_new` is the only unguarded create in the file (`migrations.go:483-504`); an interrupted state bricks the profile open. | Non-idempotent migration in an otherwise idempotent runner. |
| A-20 | `ReadTx` pins the pool's only connection (`storage/readtx.go:37-54`) while `SetMaxOpenConns(1)`; any future write inside it hangs until context cancel. Latent (both current users are read-only). | Trap for the next caller. |
| A-21 | Profile open performs migrations and full-table scans while holding the manager-wide mutex (`space/space.go:257-426`), blocking every other profile's `Get`. | One large profile stalls all users on first access. |
| A-22 | Secrets are sealed without AAD (`secrets/secrets.go:127-156`), so ciphertext is transferable between secret rows; `Delete` is check-then-delete. | A write-capable mistake/import can make API B authenticate with secret A. |
| A-23 | **Auth (fold into D-117):** `/auth/step-up` and `/account/password` are **not rate limited** (login/login-invite are), making a stolen session a password oracle and a PBKDF2 CPU amplifier (`auth_routes.go:206-230`); a request **without** the device cookie is treated as "no signal" rather than a mismatch (`auth/sessions.go:78-107`), so the device verdict silently disappears; a password change does not revoke other families unless `revoke_others` is sent (`account_routes.go:60-71`); login/IP throttling and IP attestation collapse behind a reverse proxy (`dispatch.go:145`). | Pre-multiuser hardening set. |

## Chat pipeline findings

| ID | Finding | Why it matters |
|---|---|---|
| C-01 | **Changing the scenario rewrites a non-greeting first reply.** `chat/turns.go:126-136` accepts any first `assistant` row whose `origin` is empty or `greeting`, and a main reply commits with `origin=""` (`draft_variants.go:220-230`). Delete the first user turn, change the scenario, and `syncGreetingTurnLocked` overwrites the reply text with the new first message. `RegenerateTurn` uses the precise `meta.ownerKind == "greeting"` test (`draft_regenerate.go:126`). | Silent history rewrite; data loss with no undo. |
| C-02 | **Swipe/retry ignores the prompt override and erases it.** `image_job.go:59,101-133` branches on `Origin == "manual-raw"`; a scene/auto image always re-runs textgen and then `updateImagePrompt(..., "")` **overwrites** the stored override, contradicting the inspector's own promise (`image-inspector.ts:221`). `TestImageRegenerateVariant` only covers raw rows. | A user-typed prompt or a reproducible seed/prompt pair is silently replaced. |
| C-03 | **Reply-generated images anchor to the user prompt, not the reply.** `reply.go:200` (and `party_turns.go:437`, `party_universe.go:176`, `draft_regenerate.go:96,262`) pass the prompt's id as the anchor; nothing re-anchors on commit. Consequence verified in the frontend: `media-rail.ts:159` only lists images whose anchor *is* the newest assistant turn, so reply images never appear in the rail, and `chat-history-rows.ts` renders them between the prompt and the reply they illustrate. | The shipped `image_tag` rule (the default trigger) produces images in the wrong place. |
| C-04 | **Adaptive pool ceiling collapses to 1** for `client`/`fixed` endpoint APIs (and for an API row that relies on a preset default base URL): the key uses the **resolved** URL (`jobs_submit.go:264-278`, `rc.Connection`) while `poolCeilingLocked` compares the **raw** `a.Connection` (`pools.go:55-93`), so nothing matches and `ceiling = 1`. `client` mode also keys per caller IP. | Configured concurrency is silently capped at one request. |
| C-05 | Group commit is not atomic (`draft_variants.go:191-245`): each draft appends in its own transaction, then the group row is deleted. A mid-loop failure leaves earlier drafts committed with the group still open, so the next commit re-appends them. | Duplicate replies after a transient error. |
| C-06 | A failed swipe leaves the group open with no autosave: `reopenGroupLocked` disarms the timer (`draft_regenerate.go:299`) and only `addDraftVariant` re-arms it, so a provider error leaves previously committed history as a permanent carousel. | A reply can sit as an uncommitted draft indefinitely. |
| C-07 | An empty generated reply is committed as a blank assistant row: only greetings skip empty text (`draft_variants.go:195-203`), while `reply.go`/`streamUniverse` create a draft even for `visible == ""`, and `addDraftVariant` accepts an empty regeneration variant. The party path already guards this (`party_turns.go:406-423`). | Blank history posts and an empty Scroll turn; the visible end of A-02. |
| C-08 | **By design (2026-11-23):** bulk delete is a pure range delete (`position >= selected`); it never sweeps a prompt before the range. Deleting an assistant reply leaves its prompt as the trailing user prompt (the tail offers generate reply); the prompt can be selected in the range or deleted individually. | The sweep was removed because selecting a post for deletion must not remove history the user did not select. |
| C-09 | Roster mutations commit open drafts and clear the queue **before** validating (`party_roster.go:18-31`): a bad persona or unknown member still commits the carousel and cancels queued work. `applySettingsLocked` was hardened against exactly this (`settings.go:78-93`). | A rejected request has destructive side effects. |
| C-10 | A party-phase error leaves the group in `generating` with no timer (`reply.go:170,192-199`): finalization is skipped, so the reply does not auto-commit. Reachable via `EffectivePartySettings` failures and the "member not in this chat" branch. | Reply never commits until the next prompt. |
| C-11 | Entity Imagine ignores its admission snapshot: `StartEntityImage` captures settings for the queue, `runEntityImageJob` re-reads them (`entity_image.go:141-171`), so the connection/pool charged may differ from the one used. Chat images do this correctly (`image_job.go:35-46`). | Admission accounting is wrong for Imagine. |
| C-12 | A chat-level `image_connection` override keeps the previous connection's defaults: `customize` runs before the chat patch (`image_settings.go:151-179`), so width/height/steps/CFG/templates come from the profile connection. | Switching image connections in Chat Settings does not switch its defaults. |
| C-13 | **Not a defect (2026-11-23):** compression is per-text and order-independent, so reordering must not recompress. `MoveTurn` keeps `compressed`/`compressed_text`; only text edits clear them (the compressor's work queue). | The contradiction was stale AGENTS wording; corrected to match the code. |

## Scroll / lore / settings findings

| ID | Finding | Why it matters |
|---|---|---|
| S-01 | **Probability references re-roll once per recursion level.** `lorebooks/evaluate.go:210-245` recomputes `trigger` for every un-chosen entry at each level, and `DefaultRecursionMax = 1` with `maxLevel >= 1` whenever *any* other entry fires (character `description` defaults to every turn). A 50% entry effectively becomes 75%, 20% → 36%. `TestProbabilityOnlyEntry` uses a single entry, so the second roll never happens in the test. | The probability trigger is the documented semantic and is measurably wrong in almost every chat. |
| S-02 | MRT (and non-ignore LB) overflow hard-fails the request: `scroll/rebuild.go:338-343` returns `ErrValidation` (HTTP 400), while `docs/plans/scroll-budget.md:67-70` and `PlanBudget` say "keep going with a hard warning". A 4k-8k window with four ordinary rounds lands here. | Small-context connections can become unable to reply at all. |
| S-03 | Universe-party reactions write their response id into the **main** cache entry (`chat/party_universe.go:41,75,153,216` → `rememberResponseID(party=false)`), so the next main reply continues from a reaction's prompt id. | Wrong `previous_response_id` chain whenever reaction and main share an identity. |
| S-04 | Living appends are bounded only by the lore ceiling, never by the reserved headroom `R` (`scroll/refs.go:139-167`); with the documented uncapped `lore_tokens: 0` + `lore_percent: 0` the cap is `-1` and an over-window payload is sent. | Payload can exceed MCW until the *next* pull notices. |
| S-05 | `MergeScroll`'s new-style budget branch re-bases missing fields on built-in fallbacks instead of the merged base (`defaults/merge.go:61-74`, `EnsureBudget(:226-259)`), so a deployment override of `user.scroll.budget.*` is dropped as soon as a profile stores `mode`. | Deployment defaults silently lose fields. |
| S-06 | TTL expiry rebuilds but keeps the stale `previousResponseID` (`scroll/rebuild.go:24-33`); only `Stale()` clears it. | A crashed-client chat resumes against yesterday's provider cache. |
| S-07 | `scope.instructions` matching misses `required` card instruction sets (`scroll/lore.go:371-377` uses toggle defaults; the prompt uses `universe.InstructionSet.Enabled`). | Keyword entries scoped to required text never fire. |
| S-08 | `{{self}}` is not expanded in a lore entry's **compressed** rendering, and the character `<Name>:` prefix is dropped (`scroll/characters.go:114-127,192-218` vs `lorebooks/spec.go:250-257`). | Literal `{{self}}` reaches the model once a compression is accepted. |
| S-09 | The lore ceiling has two implementations with different rounding/clamps (`scroll/refs.go:90-105` vs `budget.go:194-215`), so the Settings/`/scroll/preview` number can differ from what the engine enforces. | Preview and engine disagree. |
| S-10 | `deathAt` / `prefixHash` are written and never read (`scroll/engine.go:277-279`); engines are only removed by `Forget`. | Documented death TTL and prefix-mismatch rebuild do not exist; memory grows per chat/identity. |
| S-11 | Chat lorebook append order comes from map iteration (`scroll/lore.go:103`), so two edits in one pull window can swap `[G1,R5]`/`[G1,R7]` between runs and change `prompt_cache_key`. | Non-deterministic prompt text breaks cache reuse. |
| S-12 | Recursion validation gaps: `recursion_max: 0` silently becomes 1 (feeding S-01), `recursion_only > recursion_max` is accepted and can never fire, and `Validate` accepts negative windows that `Normalize` rejects. `lorebooks/doc.go:14` still advertises a cooldown bound that has no field (D-124). | Two layers disagree; docs promise removed behaviour. |
| S-13 | BM25 truncates the keyword list to the first 4 by default and `b` is inert (`textmatch/textmatch.go:95-120`); long keyword lists behave differently under substring vs score matching. | Follows D-119, but the truncation is not documented in the editor. |

## WebUI findings

| ID | Finding | Why it matters |
|---|---|---|
| U-00 | ResizeObserver loop notifications surface as application faults (live L-01). Reserved a filter slot next to the cross-origin check. | Scary banner on a healthy app. |
| U-01 | The party roster's blanket `@keydown` (`party-manager.ts:501-518` bound in `party-manager-views.ts:63`) also catches keys from the persona `ui-select` and row buttons: arrows move roster selection while scrolling the dropdown, Enter opens the trigger modal, Tab is `preventDefault`ed in both directions (focus trap). | Keyboard use of the panel is broken. |
| U-02 | Party ⚡ is not guarded by `store.generation.streaming` (`state/reply-runtime.ts:105-120` runs `beginGeneration()` before any check), unlike regenerate (`state/regenerate.ts:11-25`). Starting it mid-stream wipes the live buffer, clears party boxes, and the second job's `job_done` marks the still-running reply finished. | Losing a reply by clicking a button. |
| U-03 | A superseded chat open still completes: `store.load` returns silently on a stale `loadSeq` (`state/store.ts:173-192`), yet `navigation.open` then writes `lastChat`, sets `renderedChatId`, and `attach()` sets `streaming:true` before any active-chat check (`navigation.ts:40-58`, `reply-runtime.ts:130-149`). | Resume-last points at the wrong chat; a foreign job makes the new chat look busy. |
| U-04 | The image inspector/variant selection is not reset on chat switch (`chat-history.ts:191-192,218-242`), so its `chatId` becomes the new chat while the `ImageView` still belongs to the old one. Regenerate/delete then target the new chat with a foreign id. | Cross-chat mutation/404 from a stale panel. |
| U-05 | `settings-connections.load()` has no sequencing (`settings-connections.ts:387-407`); an older load resolving last overwrites a fresh save and can render "Connection not found". | Just-created connections appear to vanish. |
| U-06 | Universe library `select()` assigns `_card`/`_editing` after an await with no sequence guard (`settings-universes.ts:134-149`); fast selection can pair card A's body with selection B and save A. | Edits the wrong card. |
| U-07 | `refreshContext()` lacks a per-request ordering counter (`state/store.ts:368-381`), unlike turns/images/drafts; a slow pull can overwrite a newer budget payload. | Budget bar shows stale numbers. |
| U-08 | The trigger modal rewrites a nil trigger set as `every: 1` (`state/party.ts:37-75`); in sticky mode that turns "always speaks" into "speaks while onstage". | A no-op save changes behaviour. |
| U-09 | Only `/image` is reserved against quick-reply shortcuts (`state/quick-replies.ts:84-94`); a `/roll` reply shadows dice. | Command silently stops working. |
| U-10 | The landing header loads the user name once (`landing-menu.ts:124-130`) and never re-reads `subscribeProfile`, so renaming the profile leaves it stale. | Cosmetic staleness. |
| U-11 | `builders.ts:9-16` orders libraries Universes → Promptbook → **Characters → Lorebooks**, while `AGENTS.md` says **Lorebooks → Characters**; landing also prepends an undocumented "Search history". `builders.test.ts` pins the current order. | Doc/code drift pinned by a test. |

## Doc/code drift

| Claim | Code |
|---|---|
| `plans/scroll-budget.md`: MRT/LB overflow "keeps going with a hard warning" | engine returns 400 (S-02) |
| `lorebooks/doc.go`: scope "and cooldown bound what is scanned" | no cooldown field (removed by D-124) |
| `scrollcache-identity.md`: death TTL evicts, prefix mismatch rebuilds | both are write-only (S-10) |
| AGENTS/`D-073`: Kobold diagnostics paths | `/models` reported, `/api/v1/model` called (A-12) |
## Fixed after this audit (2026-11-23)

| Item | Change |
|---|---|
| A-01 | Streaming reads now carry an inactivity watchdog (`api.DefaultStreamIdle` 180 s, `Client.StreamIdle` override) and the outbound transport sets `ResponseHeaderTimeout`; a stalled stream fails the job instead of holding the chat's target lock and pool slots. |
| A-02 | In-band `error` objects, `error` frames, non-SSE 200 bodies (provider message or bounded snippet), and non-streaming 200 error objects fail with `apperr.ErrUpstream` (HTTP 502, code `upstream`). That class is terminal in `classifyFailure`, so the provider's answer is reported once instead of being retried through the backoff ladder. |
| A-03 | Pools are process-wide and outlive a chat close (`forgetChat` no longer sweeps them); the per-second tick evicts a pool only after `poolIdleTTL` (one hour) with no active call, so learned capacity/cooldown survives an unrelated tab close. |
| A-04 | Only a hard-pinned provider selector is part of the pool key (`ProviderSticky`); a soft selector is a preference, so those connections share the auto pool and its cap. |
| A-05 | With adaptive pools disabled, a 429/503 `Retry-After` raises the retry wait (capped by `max_cooldown_secs`); wrapped HTTP errors are recognized via `errors.As` in both the wait and the pool cooldown. |
| S-07 | `loreContext` uses `InstructionSet.Enabled`, so a required set is scanned by keyword scope even when its toggle default is off, matching the prompt. |
| S-08 | Universe and character renderings expand `{{self}}` in the compressed form, and character entries keep their `Name:` / `Name / entry:` prefix, so an accepted compression reads like the original. |
| S-09 | `LoreBudgetFor` is the single ceiling formula (clamps 64000/80, nearest-token rounding); the engine delegates to it, so the preview and the engine agree. |
| S-11 | Pending chat lore edits are applied in ascending reference order, so the same inputs produce the same prompt text and prompt-cache key. |
| S-10 | A manager-level sweep (at most once a minute) drops engines whose `death_secs` TTL has passed, so the next pull rebuilds from the database; `death_secs = 0` still keeps engines until the chat is forgotten. |
| C-07 | A raw-empty reply fails with `upstream`; a rule/action-suppressed reply emits `done` with no draft and no reactions; an empty universe reaction skips its turn; whitespace-only variants are rejected by regeneration and skipped by commit. |
| A-12 (part) | The Kobold reader no longer drops a final token sent together with `finish_reason`. |
| S-01 | Probability is rolled at most once per entry per pull and never in a recursion pass; an already-transient entry rolls first (a hit skips keyword/score), and a failed roll can no longer be re-rolled into a success by a later pass. |
| S-01 (ordering) | Each pass now collects its matches and feeds them to the next pass, so results no longer depend on entry order and depth 0 cannot recurse silently. |
| S-12 (part) | `recursion_max: 0` disables recursion and round-trips; `recursion_only` cannot exceed the depth and requires keywords; both `Normalize` and `Validate` enforce the invariants. |
| S-04 | Appends and the transient block are their own soft blocks. The append budget is always finite: with an explicitly uncapped lore ceiling (0/0) the append percentage applies to MCW. Ignore-budget references are inserted first (they may exceed the budget), the rest fill it in priority order, and an over-cap reference is skipped for the turn — never a rebuild trigger. Default `lore_append_percent` lowered 20 → 10. |
| S-05 | A sparse new-style profile budget (explicit `mode`, only overridden fields present) now inherits omitted fields from the merged base — deployment `user.scroll.budget.*` overrides survive a mode change. Fields that are present stay literal, including `0` for the lore sides, overage, and `rebuild_turns`: the raw JSON keys are consulted so an omitted field can never collapse to zero (which previously produced uncapped lore and a zero append budget). |
| S-06 | A TTL-expired rebuild drops `previousResponseID` (and its prefix hash), so it starts a fresh provider chain even when the rebuilt prefix is byte-identical — the provider has likely evicted the old response. `resetCache` clears both as well. |
| C-04 | The pool key is **URL-first**. An `api` row with a stored base URL keeps URL identity, so equivalent rows still share one pool; a row with no base URL (preset default) or a `client`/`fixed` endpoint whose URL is derived per request adds the API row id, so it sums its own connection caps instead of flooring at one. `client` mode keeps the effective per-client URL in the key, so different browser endpoints stay separate pools. |
| C-01 | A scenario switch appends the new scenario's selected greeting as a committed tail turn (an empty chat reseeds the greeting draft as the opening) and never rewrites an existing turn. Greeting arrows rewrite only the newest committed `origin=greeting` turn, so a normal reply is never eligible; a same-value scenario save keeps the draft and selection. |
| C-05 | Group commit writes every selected variant, resolves reply-to-draft anchors, and deletes the draft/group rows in one `storage.CommitTurnGroup` transaction; a mid-commit failure leaves the group open, so a retry cannot duplicate replies. |
| C-06 | A failed swipe re-arms the reopened group's autosave from the moment the group is open, so prompt/stream failures restore the previous reply instead of stranding it in a timer-less carousel. |
| C-09 | Roster writes validate the persona/id/config (and existence for delete) before finalizing drafts or cancelling queued work; a rejected mutation leaves both untouched. |
| C-10 | A party-phase failure still finalizes the group (`finalizeGroupAfterPhases`: state transient + autosave timer), so the main reply cannot stay `generating`; the same helper covers the done-event and reply paths. |
| C-11 | Entity Imagine captures `ProfileImageSettings` at admission on the job; the runner generates from that snapshot instead of re-reading the profile. |
| C-12 | The image connection-defaults layer follows the chat patch's effective `image_connection`, so switching the target switches its sizes/templates while an explicit patch field still wins. |
| U-00..U-10 | Superseded chat opens no longer write `lastChat`/attach; party generate is blocked while a reply streams; the image inspector resets on chat switch; connections, universe selection, and context pulls are request-sequenced; the trigger modal preserves a nil trigger set via an explicit Always speaks switch; every prompt-command token is reserved against quick replies (UI derives it from `PROMPT_COMMANDS`, server validates); the landing user name follows profile changes; ResizeObserver loop notifications are filtered; and roster key handling only applies to a focused row. |
| S-13 (advice) | Score matching is a pass-0 method only (recursion re-tests keywords), because BM25 over a growing corpus per entry and pass is the expensive path. |
| S-02 | The payload never exceeds MCW. When the hard blocks would overflow, non-`ignore_budget` lore is trimmed first, then up to half the configured recent rounds (oldest first) are dropped. Only `INSTRUCT + CT` or the protected minimum plus untrimmable `ignore_budget` lore still hard-fail. AT = 0 / small AT is a warning, and overage mode no longer sends an over-ceiling prompt. |
| S-03 | A provider response id is reused only while its recorded prefix hash still matches the payload being sent; a rebuild/prefix change drops it. Specialized universe reactions (different identity or `party_specialized`) neither read nor write an id; piggyback reactions keep the main entry. Grouped party generation no longer writes the main entry before the caller's short/piggyback decision. Image textgen never touches ids. |
| C-03 | Reply, party, and universe-reaction images carry the producing draft key; `CommitTurnGroup` re-anchors them to the committed turn in the same transaction (the prompt anchor is only provisional), so the media rail and history place them after the reply. |
| A-08 | `ReopenGroup` re-anchors images of the turns it deletes to the nearest surviving lower turn (the same helper as single/range deletes); branch cloning inserts images with `variant_of = 0`, maps source to destination ids, and rewrites the variant root (0 when the source root was not copied). |
| C-02 | A regenerated scene/auto image with an explicit prompt stores `prompt_override` and skips textgen, and the runner never overwrites that stored prompt; a plain retry still regenerates the scene description. |
| A-06 | Base64 and data-URL results are sniffed (`http.DetectContentType`) and non-images are rejected, so the stored MIME, extension, and served type match the bytes. |
| A-07 | A provider result URL bypasses proxies, re-validates every redirect hop (at most 5), and dials only the vetted resolved IP unless the provider endpoint itself is local; `image.trust_proxy` (profile, default off) trusts the configured HTTP proxy as the egress boundary instead. |
| A-09 | Native generation renders the negative template against the prompt (`renderNegativePrompt`), so `{{prompt}}` is expanded there as it is in the two-step path. |
| A-10 | Connection create/update decode `params.chat`/`params.image` into `ChatOptions`/`ImageOptions` and run `Validate`, so out-of-range values, wrong types, and malformed `request_json` fail with 400 instead of at generation time. |
| A-11 | `params.chat`/`params.image` must be JSON objects; a stringified section is rejected (and `TypeError` maps to `ErrValidation`), so the reader can never silently fall back to defaults for one. |
| A-14 | Backup and inspect handles open through the standard storage opener, so they carry the busy timeout and pragmas instead of racing an idle sweep. |
| A-15 | SQLite pragmas ride on the DSN (`_pragma=...`), so every pooled connection - including a replacement after `ErrBadConn` - has `foreign_keys`, `busy_timeout`, sync, cache, `temp_store`, and mmap. |
| A-16 | `DeleteChat` removes the DB first (never stripping a live WAL), then attempts both sidecars and reports the first failure; a media-delete failure is returned after the in-memory cleanup instead of being discarded. |
| A-17 | `space.Delete` reserves the profile with the same busy/closing gate as `CloseIfIdle` and answers `ErrBusy` instead of closing handles under a live request. |
| A-18 | Staged restore rejects any DB whose `schema_version` is newer than this build's per-tier maximum (`storage.CurrentSchemaVersions`). |
| U-11 | Docs now match the built menu: landing is Search history → Universes → Promptbook → Characters → Lorebooks, and the chat Global libraries use the same order. |

Plan and decisions: [plans/stream-fault-handling.md](../../plans/stream-fault-handling.md).
D-129 keeps the admission/pool half; D-133 keeps the remaining chat-pipeline items.

## Recommended fix order

Bugs only; each item is independently shippable with a regression test.

1. **A-02 + A-01 + C-07** - **done 2026-11-23**: a mid-stream error frame fails
   the job, a streaming call has an idle watchdog, and an empty visible reply
   never commits a blank turn. This is the only class that silently produces wrong
   output (empty reply reported as success).
2. **C-01** - restrict greeting sync to rows that were actually seeded as
   greetings; add the negative test.
3. **S-01** - **done 2026-11-23**: one roll per entry per pull, never in a
   recursion pass, with the transient-first optimization; recursion is
   keyword-only and score is pass-0 only.
4. **S-02** - **done 2026-11-23**: the payload is capped at MCW by sacrificing
   lore first and then at most half the recent rounds; only the protected
   minimum and untrimmable `ignore_budget` lore can fail, and AT = 0 warns
   instead of erroring.
5. **C-03 + C-02 + A-08** - image anchoring (reply anchors, reopen/branch
   invariants) and the regenerate prompt override.
6. **A-06 + A-07 + A-09** - image content type, redirect-safe fetch, native
   negative template.
7. **C-04** - pool ceiling from the resolved endpoint (or key pools by API id).
8. **C-05 + C-06 + C-08 + C-09** - group commit atomicity, failed-swipe recovery,
   single-prompt rewind, validate-before-destroy.
9. **U-02 + U-04 + U-03** - the three ways the UI acts on stale generation or
   stale chat state.
10. **A-14 + A-15** - backup `busy_timeout` and DSN pragmas (data durability).
11. **A-23** under D-117 before any multi-user deployment.
12. **U-00, U-01, U-05, U-06, U-07, U-08, U-09, U-10, L-03** - small, isolated.
13. **A-10 + A-11 + A-12 + A-13, C-10..C-13** - write-time validation,
    diagnostics, and the remaining chat-pipeline state bugs.
14. **S-07..S-13** - scroll/cache correctness pass (S-03..S-06 are done;
    S-07..S-13 remain: instruction scope, compressed `{{self}}`, dual ceiling
    formula, dead cache state, append ordering, BM25 details).

## Recorded for later (no code this pass)

- **D-129** generation admission/execution hardening (stream watchdog, error
  frames, pool lifetime/key/ceiling, `Retry-After`).
- **D-130** chat image invariants (reply anchors, reopen/branch remapping,
  regenerate prompt override, content type, redirect-safe fetch, native negative).
- Auth measures extend **D-117**; packaging/companion extends **D-087** and
  **D-128**.

## Notes

- The 2026-11-23 audit's party/prompt findings (P-01..P-06) still hold; nothing
  here contradicts them.
- D-126 (promptbook post scoping) behaves as documented in this run; the
  per-surface filtering was exercised indirectly by the party/universe split.
- Live testing used a throwaway data directory; no repository data was touched.
