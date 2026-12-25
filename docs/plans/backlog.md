# Backlog and open decisions (authoritative index)

**Purpose:** single owner for open issues, unscheduled backlog, and deferred decisions. Design pages own current behavior; this page owns what is not built yet. Keep only forward-looking state; no dropped/retracted history. Everything listed or deferred here is approved: build it when it fits technically, without waiting to be asked, unless the item says it waits on the user. Next-step recommendations must consider this page, not only [PLAN.md](PLAN.md) `Active`.

## Open issues (not yet built)

| Issue | Notes | State |
|---|---|---|
| Browser compression residuals (C1-C3 landed) | Engine registry/arbitration (C1), browser ONNX runtime (C2), and wiring/claim/status/config (C3) are landed and verified; see `docs/archive/plans/browser-compression*.md`. Remaining open: (1) one manual real-browser reload cache-survival confirmation (headless Chromium `Cache.put` env failure only) -- if it fails, open an OPFS-backed model store issue; (2) fp16/WebGPU path blocked until an ORT >= 1.30 webgpu build is bundled (q8 always WASM per EP policy); (3) browser model cache eviction policy unspecified. | Residuals open |
| General review follow-ups | Account transition fencing (multi-user only) and the partly checked [RP verification targets](../reviews/2026-12-21-review-triage.md#rp-verification-targets-unverified-not-confirmed-defects). | Unscheduled |
| Authoring follow-ups | New-connection detour (Create API/secret) does not return to the draft; shipped-default reimport has no UI (`/profile/seeds/reimport`). | Unscheduled |
| Nuxt UI vendor reuse | Built ([S1-S8](ui-vendor-layout.md)); only the manual visual checks of S7c and S8 are left. | Visual checks open |

## Backlog (unscheduled)

| Item | Area / notes |
|---|---|
| Shared-folder UI | Server upload/export/import routes exist ([libraries-sharing](../../server/docs/libraries-sharing.md)); the UI still only lists and downloads. `DELETE /shared-files/{name}` removes one (public: administrators only). |
| Shared label-help copy system | Unified label-help tooltips/copy across editors and settings; unscheduled. Current UI uses per-field inline help + vendor tooltips + tour/shortcut help. |
| Live debug activity terminal | Live client activity log/debug terminal; unscheduled. Current Debug surface covers toggles, sync/health summary, and diagnostics links only. |
| Panel-local free arrangement on side panels | Blank side panels can host freely arranged surfaces on top of them (panel-local window-style placement/z-order); unscheduled. |
| Nuxt UI trailing seams (R9) + deep-dives | Action-type allowlist tightening (client `ActionRequest` vs server allowlist; contract-coordinated) + 3 unstarted deep-dives (card extension authoring, prompt-cache keepalive UI fit, selection-delete semantics). |
| Guided lorebook and character steps: UI (D-158) | The server generates the kinds `lorebook` (saves as it is through the lorebook create route) and `character`, both with a universe as `context` ([guided](../../server/docs/guided.md)). Needed: merge targets in the stepper, then `next_kinds` of `universe` names both. |
| Vectors, lore by meaning, web search (D-119/D-031) | Designed: [retrieval.md](retrieval.md). Vectors are a low-priority option: the user expects little from them. |
| Automatic images: UI (D-153) | The server makes a picture after every `image.auto_every` main replies ([images-media](../../server/docs/images-media.md)). Needed: the number field in the image settings (profile and chat, 0 = off) with a note that each picture costs a text call and an image, and dropping a picture whose `reply_row_id` is no longer in the chat, because a regenerate deletes it on the server without an event. |
| Lore/extension UI | The server accepts `probability_gate` and `cooldown` on lore entries and runs card-declared commands ([lore](../../server/docs/prompting-lore.md), [extensions](../../server/docs/extensions.md)); the entry editor has no fields for the first two and the slash menu does not offer declared commands. |
| Continue into the same reply: UI (D-116) | The server extends the tail reply as a new variant and names it in `start.extend_row_id`; the UI and mock still show the streamed text as a separate message until the commit. |
| View transform: display rules (D-112) | Macro names, line breaks, tables and code blocks are built ([functional spec](../../ui/nuxtui/docs/functional-spec.md)). Not built: user-written display-only regex rules, syntax highlighting. |
| Character expressions (D-056): UI | The server chooses and stores the feeling of a reply ([expressions](../../server/docs/expressions.md)). Needed: a picture per speaker (panel or beside the message) from `GET /chats/{id}/expressions` and `meta.expression` of the newest row that has one, updated by the second `commit` event; a quick way to tag gallery pictures `expression:<name>`; choosing by hand (`/expression turn=<id> <name>`); the settings `expressions.mode` (profile and chat), `expressions.keywords`, and the instruction text. |
| Expressions in commands (D-052): UI | The server evaluates them ([command expressions](../../server/docs/command-expressions.md)) and the composer already runs them. Needed: `/if`, `/calc`, `/store`, `/summary`, and `/expression` in the slash menu and help, and a short hint beside the command field of a regex rule. |
| Provider ecosystem | Optional tool-calling adapter; tool capability metadata. |
| Editor token counters | Reuse `POST /prompting/tokens`; decide connection context for editors (lorebook/promptbook/character/universe/chat settings/quick replies/guided). |
| Search UI | Render `snippet` runs and page empty-query browse via `next_cursor` (server: [chat](../../server/docs/chat.md)). |
| Favorites/tags/sorts (D-164/D-165) | UI for favorites and the list filter/sort parameters (server: [libraries-sharing](../../server/docs/libraries-sharing.md)). |
| Gallery UX (D-088) | UI for bulk import, bulk tags, and reorder. Tag presets: saved tag sets to apply to gallery pictures. |
| Public image links: UI (D-113) | The server makes links to single pictures ([images-media](../../server/docs/images-media.md#public-links)). Needed: the administrator switch `sharing.public_links` (off by default); "Copy link" on chat and gallery pictures with an optional end date, shown only while `GET /public-links` says `allowed` (the address is returned once, as a path to put after the server's own address); a list of live links with revoke. |
| Image regenerate-in-place: UI (D-110) | The server accepts `image.regenerate {in_place: true}` ([images-media](../../server/docs/images-media.md)); the UI only offers variants. It should warn that the old picture is lost. |
| Entity CRUD affordances | Entity reset; UI for a staged restore: apply now (`POST /admin/backups/pending/apply`; the server reloads, everyone signs in again, and `restore_error` in `GET /admin/status` says why one was refused) and cancel (`DELETE /admin/backups/pending`). UI for the database summary (`GET /admin/backups/databases`, `?check=true` adds integrity). Backup download not offered. |
| Party job counts (UI) | The UI does not show the `stages_committed`/`stages_total` job counts yet. |
| Outbox full-CRUD coverage (deferred decision) | Optional result-wait contract for records/library/settings/media mutations; currently blueprint narrowed to actual split. |
| Pool ceiling | The server takes `pool_max` 0 as no ceiling, but ships 32. The queue settings refuse 0 (`profile-config-core.ts`, `min: 1`); allow it there, label 0 as "no limit", then ship 0. |
| First account from another machine: UI | The server accepts the first setup from a container port or another machine with the code from its log ([security](../../server/docs/security.md)). Needed on the setup page while `GET /auth/status` says `setup_code_required`: a field for `setup_code`, a required password, and a line that says where the code is. |
| Retry notice stays (UI) | `ui/nuxtui/src/sync/streams.ts` should clear `throttled` when text, reasoning, a commit, or an artifact arrives, as the server snapshot does. |
| Sidecar device choice | Low priority: the sidecar runs the int8 models on the CPU. GPU inference needs other model builds (fp16) and per-platform runtimes, one of which needs an npm install script that setup does not run. |
| Speech: UI (D-005) | The server reads replies aloud ([speech](../../server/docs/speech.md)). Needed: the connection type `tts` in the connection editor with its options (`CONNECTION_TYPES` allows only chat and image now); the `speech.*` settings in profile and chat; a `voice` field on character sheets and universe cards; a play/stop button per message that submits `speech {row_id}` and plays the `audio` artifacts in `part` order from one queue in the shared sync layer, stopping with a `cancel` that names the action; and an autoplay switch that plays only in the window that sent the message, because browsers block sound elsewhere. |
| Usage list: pictures and speech (UI) | The server records picture and speech calls ([usage](../../server/docs/usage.md)). Needed in `usage-helpers.ts`: labels for the purposes `image` and `speech`; `images`, `input_chars` and `audio_seconds` in the call summary, call rows, totals and CSV; no token figures or speed for calls that have none. `GET /usage` also returns `other`, the calls that belong to no chat (manual compression, pictures and guided text for library cards), with the list at `GET /usage/other`: show it beside the chats. |
| Stored-request capture/replay (D-083) | Raw-body replay seam + bounded capture store; optional/deferred. |
| Chat export and import: UI | The server exports a chat (`GET /bundles/archive/chat/{id}`) and adds one back as a new chat through the archive import (`POST /bundles/import-archive`, shared files included); `results[0].id` is the new chat and `unresolved` lists what this profile does not have. The UI has no button for either. Hosted sharing features stay out until a server design exists. |
| UI data layer: chat lore loading | `stores/chatLore.ts` loads books, attachments, entries, and starred notes through separate scope-token loaders; load a chat's lore as one unit and drop the local loader variant. |
| UI data layer: guided request status | `stores/guided.ts` copies outbox, action, and job progress onto its request cards; derive the status from the mirrored rows instead. |
| UI data layer: panel layout writes | `stores/chatWorkspace.ts` keeps its own optimistic copy of the per-chat panel layout with an echo guard; write optimistically to the UI-state mirror and read it back. |
| UI data layer: party panel drafts | `PartyPanel.vue` holds its own roster/member edit copies; move them to the shared draft store. |
| UI data layer: gallery and admin mirroring | Entity gallery media and admin lists (accounts, audit, backups, status) are fetched per window into store or component refs; mirror them like the other records. |
| UI data layer: pending sends | Pending/failed send display is assembled in `stores/chat.ts` from outbox rows and store-local error maps; derive it from the outbox alone. |
| Release tag/publish | Pre-releases only, alpha or beta by condition, and none before it is agreed with the user. 1.0 waits until the user has tested it fully and says so. |
| UI test stability (nuxtui) | `src/views/__tests__/PopoutView.media.test.ts` self-dialog `waitFor([data-media-*])` timeout widened to 5s (lazy module import); watch for repeat under CI load. Presence smoke case: chat-open pin-to-bottom can report a scroll intent that consumes the 10s presence leading edge, so the pointer report lands as the +10s trailing flush; poll widened to 16s; watch for repeat. |

## ID notes

- D-170: compression ownership split; C1-C3 landed (residuals in the open-issues row above); sidecar residency is described in [companion.md](../../server/docs/companion.md).
