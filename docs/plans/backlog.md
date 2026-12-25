# Backlog and open decisions (authoritative index)

**Purpose:** single owner for open issues, unscheduled backlog, and deferred decisions. Design pages own current behavior; this page owns what is not built yet. Keep only forward-looking state; no dropped/retracted history. Everything listed or deferred here is approved: build it when it fits technically, without waiting to be asked, unless the item says it waits on the user. Next-step recommendations must consider this page, not only [PLAN.md](PLAN.md) `Active`.

## Open issues (not yet built)

| Issue | Notes | State |
|---|---|---|
| Browser compression residuals (C1-C3 landed) | Engine registry/arbitration (C1), browser ONNX runtime (C2), and wiring/claim/status/config (C3) are landed and verified; see `docs/archive/plans/browser-compression*.md`. Remaining open: (1) one manual real-browser reload cache-survival confirmation (headless Chromium `Cache.put` env failure only) -- if it fails, open an OPFS-backed model store issue; (2) fp16/WebGPU path blocked until an ORT >= 1.30 webgpu build is bundled (q8 always WASM per EP policy); (3) browser model cache eviction policy unspecified. | Residuals open |
| General review follow-ups | [Review triage](../reviews/2026-12-21-review-triage.md#confirmed-problems--design-decisions-still-open) - open: account transition fencing (multi-user only). Fixed 2026-12-24: suppressed-only phase commands, compression eligibility, group greeting import kept flattened by decision; [RP verification targets](../reviews/2026-12-21-review-triage.md#rp-verification-targets-unverified-not-confirmed-defects) partly checked. | Unscheduled |
| Authoring follow-ups | New-connection detour (Create API/secret) does not return to the draft; shipped-default reimport has no UI (`/profile/seeds/reimport`). | Unscheduled |
| Nuxt UI vendor reuse | [Vendor layout remediation plan](ui-vendor-layout.md) - target design with vendor API decisions and dependency-ordered implementation slices; see linked design and roadmap for entry gates. | Deferred |

## Backlog (unscheduled)

| Item | Area / notes |
|---|---|
| Shared-folder UI | Server upload/export/import routes exist ([libraries-sharing](../../server/docs/libraries-sharing.md)); the UI still only lists and downloads. No shared-file delete route. |
| Shared label-help copy system | Unified label-help tooltips/copy across editors and settings; unscheduled. Current UI uses per-field inline help + vendor tooltips + tour/shortcut help. |
| Live debug activity terminal | Live client activity log/debug terminal; unscheduled. Current Debug surface covers toggles, sync/health summary, and diagnostics links only. |
| Panel-local free arrangement on side panels | Blank side panels can host freely arranged surfaces on top of them (panel-local window-style placement/z-order); unscheduled. |
| Nuxt UI trailing seams (R9) + deep-dives | Action-type allowlist tightening (client `ActionRequest` vs server allowlist; contract-coordinated) + 3 unstarted deep-dives (card extension authoring, prompt-cache keepalive UI fit, selection-delete semantics). |
| Guided lorebook and character steps: UI (D-158) | The server generates the kinds `lorebook` (saves as it is through the lorebook create route) and `character`, both with a universe as `context` ([guided](../../server/docs/guided.md)). Needed: merge targets in the stepper, then `next_kinds` of `universe` names both. |
| Recall setting: UI (D-119) | The server reads `scroll.recall.max_tokens` (0 = off, up to 64000; [scroll](../../server/docs/prompting-scroll.md#recall)). Needed: a field on the scroll settings tab (1000 is a sensible start) and a readable name for the `chat-recall` block in the context view. |
| LLM compression method: UI | The server has an alternative compression method that uses a chat model ([companion](../../server/docs/companion.md#llm-method)). Needed: accept `llm` in the engine list (`COMPRESSION_ENGINE_IDS` and its validator reject it now), an "Add LLM method" entry worded as another way to compress beside the others, the connection picker for `compression.llm.connection_id`, mode, limits and prompts, a note that every turn is a paid call and a cheap model fits best, and a readable name for the usage purpose `compression`. |
| Vectors, lore by meaning, web search (D-119/D-031) | Designed: [retrieval.md](retrieval.md). Vectors are a low-priority option: the user expects little from them. |
| Automatic images: UI (D-153) | The server makes a picture after every `image.auto_every` main replies ([images-media](../../server/docs/images-media.md)). Needed: the number field in the image settings (profile and chat, 0 = off) with a note that each picture costs a text call and an image, and dropping a picture whose `reply_row_id` is no longer in the chat, because a regenerate deletes it on the server without an event. |
| Lore/extension UI | The server accepts `probability_gate` and `cooldown` on lore entries and runs card-declared commands ([lore](../../server/docs/prompting-lore.md), [extensions](../../server/docs/extensions.md)); the entry editor has no fields for the first two and the slash menu does not offer declared commands. |
| Continue into the same reply: UI (D-116) | The server extends the tail reply as a new variant and names it in `start.extend_row_id`; the UI and mock still show the streamed text as a separate message until the commit. |
| View transform (D-112), scripting (D-052), expressions (D-056) | Wait on the user: only seams are named. Undefined: what a view transform may change and who writes its rules; whether scripting is wanted beside regex/commands and what it may reach; how an expression is triggered, how gallery images are tagged, and where the picture shows. |
| Provider ecosystem | Optional tool-calling adapter; tool capability metadata. |
| Editor token counters | Reuse `POST /prompting/tokens`; decide connection context for editors (lorebook/promptbook/character/universe/chat settings/quick replies/guided). |
| Search UI | Render `snippet` runs and page empty-query browse via `next_cursor` (server: [chat](../../server/docs/chat.md)). |
| Favorites/tags/sorts (D-164/D-165) | UI for favorites and the list filter/sort parameters (server: [libraries-sharing](../../server/docs/libraries-sharing.md)). |
| Gallery UX (D-088) | UI for bulk import, bulk tags, and reorder. Waits on the user: "presets" (saved tag sets, or settings applied to a batch?) and "history" (which changes are recorded, and whether they can be undone) are undefined. |
| Public image links: UI (D-113) | The server makes links to single pictures ([images-media](../../server/docs/images-media.md#public-links)). Needed: the administrator switch `sharing.public_links` (off by default); "Copy link" on chat and gallery pictures with an optional end date, shown only while `GET /public-links` says `allowed` (the address is returned once, as a path to put after the server's own address); a list of live links with revoke. |
| Image regenerate-in-place: UI (D-110) | The server accepts `image.regenerate {in_place: true}` ([images-media](../../server/docs/images-media.md)); the UI only offers variants. It should warn that the old picture is lost. |
| Entity CRUD affordances | Entity reset; UI for admin restore cancel (`DELETE /admin/backups/pending`). UI for the database summary (`GET /admin/backups/databases`, `?check=true` adds integrity). Backup download not offered. |
| Party reaction to silence | Waits on the user: whether a universe reaction runs when every selected party member stayed silent ([party](../../server/docs/party.md), flow 7). The UI does not show the `stages_committed`/`stages_total` job counts yet. |
| Manual lore compression: UI | Entry editor action that sends the description to `POST /compression/preview` (`{text}` -> `{text, model}`), shows the result for editing next to the original, warns when the original has `{{` macros, and saves only on confirm through the entry update. Advanced: the same across a whole lorebook with each result reviewed. Remove the dead "Compressed render text" field in `EntryEditor.vue`. |
| Outbox full-CRUD coverage (deferred decision) | Optional result-wait contract for records/library/settings/media mutations; currently blueprint narrowed to actual split. |
| Large galleries | An archive or a duplicate of an entity with more than 256 gallery images fails at import (`maxImportAssets`); export should refuse early or the import cap should follow the archive size limit. |
| Deleted chat, running image | Deleting a chat drops its queued work, but an image call already sent to the provider runs to its end and is paid for. |
| Setup beside a running server | `-companion-setup` starts a second sidecar for its check while the server may be loading the same model; it should use the running one when it answers. |
| Pool ceiling | `pool_max` ships as 32 for APIs without a limit of their own; the ceiling should come from provider refusals alone. |
| Account table growth | `session_family` and `auth_audit` rows are never pruned. |
| First account in a container | Check that the first-account setup works through a published container port, where the browser is not on a loopback address. |
| Retry notice stays (UI) | `ui/nuxtui/src/sync/streams.ts` should clear `throttled` when text, reasoning, a commit, or an artifact arrives, as the server snapshot does. |
| Staged restore apply endpoint | Restore applies on restart only. |
| Sidecar device choice | Waits on the user: the sidecar runs the int8 models on the CPU. GPU inference needs other model builds (fp16) and per-platform runtimes, one of which needs an npm install script that setup does not run. |
| Bundled Node.js runtime (D-087) | Waits on the user: whether bundles and the container image ship Node.js for the sidecar (size, pinned version, who updates it) or keep requiring an installed Node.js 20+. |
| Speech: UI (D-005) | The server reads replies aloud ([speech](../../server/docs/speech.md)). Needed: the connection type `tts` in the connection editor with its options (`CONNECTION_TYPES` allows only chat and image now); the `speech.*` settings in profile and chat; a `voice` field on character sheets and universe cards; a play/stop button per message that submits `speech {row_id}` and plays the `audio` artifacts in `part` order from one queue in the shared sync layer, stopping with a `cancel` that names the action; and an autoplay switch that plays only in the window that sent the message, because browsers block sound elsewhere. |
| Usage list: pictures and speech (UI) | The server records picture and speech calls ([usage](../../server/docs/usage.md)). Needed in `usage-helpers.ts`: labels for the purposes `image` and `speech`; `images`, `input_chars` and `audio_seconds` in the call summary, call rows, totals and CSV; no token figures or speed for calls that have none. |
| Stored-request capture/replay (D-083) | Raw-body replay seam + bounded capture store; optional/deferred. |
| Universe/chat export/hosted features | Await explicit server support; UI hides until routes exist. |
| UI data layer: chat lore loading | `stores/chatLore.ts` loads books, attachments, entries, and starred notes through separate scope-token loaders; load a chat's lore as one unit and drop the local loader variant. |
| UI data layer: guided request status | `stores/guided.ts` copies outbox, action, and job progress onto its request cards; derive the status from the mirrored rows instead. |
| UI data layer: panel layout writes | `stores/chatWorkspace.ts` keeps its own optimistic copy of the per-chat panel layout with an echo guard; write optimistically to the UI-state mirror and read it back. |
| UI data layer: party panel drafts | `PartyPanel.vue` holds its own roster/member edit copies; move them to the shared draft store. |
| UI data layer: gallery and admin mirroring | Entity gallery media and admin lists (accounts, audit, backups, status) are fetched per window into store or component refs; mirror them like the other records. |
| UI data layer: pending sends | Pending/failed send display is assembled in `stores/chat.ts` from outbox rows and store-local error maps; derive it from the outbox alone. |
| Release tag/publish | Waits on the user: only when they ask. |
| UI test stability (nuxtui) | `src/views/__tests__/PopoutView.media.test.ts` self-dialog `waitFor([data-media-*])` timeout widened to 5s (lazy module import); watch for repeat under CI load. Presence smoke case: chat-open pin-to-bottom can report a scroll intent that consumes the 10s presence leading edge, so the pointer report lands as the +10s trailing flush; poll widened to 16s; watch for repeat. |

## ID notes

- D-170: compression ownership split; C1-C3 landed (residuals in the open-issues row above); sidecar residency is described in [companion.md](../../server/docs/companion.md).
