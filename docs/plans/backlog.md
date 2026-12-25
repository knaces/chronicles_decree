# Backlog and open decisions (authoritative index)

**Purpose:** single owner for open issues, unscheduled backlog, and deferred decisions. Design pages own current behavior; this page owns what is not built yet. Keep only forward-looking state; no dropped/retracted history. Everything listed or deferred here is approved: build it when it fits technically, without waiting to be asked, unless the item says it waits on the user. Next-step recommendations must consider this page, not only [PLAN.md](PLAN.md) `Active`.

## Open issues (not yet built)

| Issue | Notes | State |
|---|---|---|
| Browser compression residuals (C1-C3 landed) | Engine registry/arbitration (C1), browser ONNX runtime (C2), and wiring/claim/status/config (C3) are landed and verified; see `docs/archive/plans/browser-compression*.md`. Remaining open: (1) one manual real-browser reload cache-survival confirmation (headless Chromium `Cache.put` env failure only) -- if it fails, open an OPFS-backed model store issue; (2) fp16/WebGPU path blocked until an ORT >= 1.30 webgpu build is bundled (q8 always WASM per EP policy); (3) browser model cache eviction policy unspecified; (4) live `/compress` slash command (`server/internal/commands/registry.go:100-102`) contradicts the settled "no manual per-turn compression control" -- remove-or-keep decision pending. | Residuals open |
| General review follow-ups | [Review triage](../reviews/2026-12-21-review-triage.md#confirmed-problems--design-decisions-still-open) - open: account transition fencing (multi-user only), installer unit quoting (Linux). Fixed 2026-12-24: suppressed-only phase commands, compression eligibility, group greeting import kept flattened by decision; [RP verification targets](../reviews/2026-12-21-review-triage.md#rp-verification-targets-unverified-not-confirmed-defects) partly checked. | Unscheduled |
| Stop targets the queue head | The server accepts `cancel {action_id}`; composer Stop and the activity dock still send `cancel {}`, which cancels the oldest action, so an image job ahead of a queued reply is cancelled instead of the reply. | Unscheduled |
| Authoring follow-ups | New-connection detour (Create API/secret) does not return to the draft; shipped-default reimport has no UI (`/profile/seeds/reimport`). | Unscheduled |
| Nuxt UI vendor reuse | [Vendor layout remediation plan](ui-vendor-layout.md) - target design with vendor API decisions and dependency-ordered implementation slices; see linked design and roadmap for entry gates. | Deferred |

## Backlog (unscheduled)

| Item | Area / notes |
|---|---|
| Shared-folder writes (import/export between profiles) | Server shared drop folders (`<data>/shared` public across accounts, `<data>/users/<id>/shared` profile) currently support list/read/download only. Upload/write/import/export endpoints/UI for exchanging files between profiles/users are unscheduled. |
| Shared label-help copy system | Unified label-help tooltips/copy across editors and settings; unscheduled. Current UI uses per-field inline help + vendor tooltips + tour/shortcut help. |
| Live debug activity terminal | Live client activity log/debug terminal; unscheduled. Current Debug surface covers toggles, sync/health summary, and diagnostics links only. |
| Panel-local free arrangement on side panels | Blank side panels can host freely arranged surfaces on top of them (panel-local window-style placement/z-order); unscheduled. |
| Nuxt UI trailing seams (R9) + deep-dives | Action-type allowlist tightening (client `ActionRequest` vs server allowlist; contract-coordinated) + 3 unstarted deep-dives (card extension authoring, prompt-cache keepalive UI fit, selection-delete semantics). |
| Guided lorebook kind + chained character (D-158) | Registry kind/define/schema + stepper/merge target UI. |
| Retrieval/vector/websearch contributor (D-119/D-031) | Embedding/index owner, corpus source for score triggers, top-N/threshold, websearch adapter; large. |
| Image stage + textgen prefix reuse (D-153/D-134) | Declarative scene image stage in reply/prompt profiles; shared chat prefix for image textgen. |
| Lore/extension power | D-124 transient cooldown state; D-111 `/db ext` + prompt exposure; runnable definition-declared commands; D-116 same-group continuation; D-112 read-only view transform; D-052/D-056 scripting/expression seams. |
| Gated lore probability (low priority) | Per-entry choice: probability as its own trigger (current) or as a filter on top of cadence/keyword triggers; gated entries are always transient. Niche for RP, behind core chat work. |
| Provider ecosystem | D-141 connection export/import (secret refs only); D-162 model metadata fallback chain (snapshot -> LiteLLM -> models.dev -> explicit surfaced default); optional tool-calling adapter; tool capability metadata. |
| Editor token counters | Reuse `POST /prompting/tokens`; decide connection context for editors (lorebook/promptbook/character/universe/chat settings/quick replies/guided). |
| Search UI | Render `snippet` runs and page empty-query browse via `next_cursor` (server: [chat](../../server/docs/chat.md)). |
| Favorites/tags/sorts (D-164/D-165) | Entity favorites model/routes, list query params/filter/sort, UI. |
| Gallery UX (D-088) | Bulk import, bulk tags/presets, reorder, history. |
| Static image host/links (D-113) | Public/static assets + stable shareable URL contract (private bytes routes exist). |
| Image regenerate-in-place (D-110 remaining) | True in-place overwrite preserving/rebuilding variant semantics; variant rows via `image.regenerate` remain the current path. |
| Entity CRUD affordances | Entity reset; quick-reply bundle kind/import-export; admin backup restore-cancel and SQLite summary (backup download not offered). |
| Party target-flow seams (`party.md` unverified) | Grouped-reaction ordered `parent_ids`, empty/suppressed-main reaction suppression, stage progress counts. |
| Lore compression writer | Lore entries have `Compressed` render field but no server writer (compressor scans chat rows only). |
| Outbox full-CRUD coverage (deferred decision) | Optional result-wait contract for records/library/settings/media mutations; currently blueprint narrowed to actual split. |
| Staged restore apply endpoint | Restore applies on restart only. |
| Sidecar residency/eviction policy | Companion manager allowed models/max resident/LRU/preload/device (CLI preload/device + lazy cache only today). |
| Packaging options (D-087) | Bundled Node.js runtime; Docker + Windows zip CI coverage. |
| TTS execution (D-005) | Connection type/protocol, chat action, executor, `audio/<chatID>/...` media path, stream events; deferred. |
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
| Chat async-failure seam (debounce flush) | `chat/overlay.go` debounce-timer `flushPendingChat` failure is silent (no async-failure convention in chat; notify bus carries only scroll.Change). Non-destructive: dirty selections stay dirty and retry on the next sync flush path (BeginLiveAction/ReserveStage/FlushSelections/Close). Optional future seam: a chat diag/status hook if async failures need surfacing. |

## ID notes

- D-162: model metadata fallback chain (context-size backfill is current behavior).
- D-170: compression ownership split; C1-C3 landed (residuals in the open-issues row above); sidecar residency/eviction is open backlog without D-170.
