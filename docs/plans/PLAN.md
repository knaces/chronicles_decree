# Plan

Only `## Active` authorizes work; `## Deferred` holds leads to verify against code. Each item links to its open-work detail.

## Active

- **D-167 UI refactor program (integration lock)** - replace the Lit UI with Vite + React 19 + Mantine + Zustand/TanStack Query in a parallel folder (`react/`, source `app-react/`) with a one-way cutover; the D-169 server refactor S1-S5 is part of the same sequence (S1 with P3A B1; S2/S3 with P3A B2 and P3B; remaining phases before cutover); contracts: [ui-design-spec.md](ui-design-spec.md) LOCKED and [ui-refactor-roadmap.md](ui-refactor-roadmap.md) APPROVED, with D-166/D-170 as locked contracts; plans: [ui-host.md](ui-host.md) P1, [ui-state-store.md](ui-state-store.md) store, [ui-foundation.md](ui-foundation.md) P2, [ui-chat-stream.md](ui-chat-stream.md) P3A, [ui-composer-jobs.md](ui-composer-jobs.md) P3B, [ui-editor-shell.md](ui-editor-shell.md) P4A, [ui-collections-guided.md](ui-collections-guided.md) P4B, [ui-remaining-surfaces.md](ui-remaining-surfaces.md) P5, [ui-cutover.md](ui-cutover.md) P6; preflight: [ui-integration-lock.md](ui-integration-lock.md) (Phase 0/1/2 complete; P1 host Phase 2, store Phase 2, P2 Phases 3-4, P3A A1/A2, D-169 server S1 and P3A B1, D-169 S2, P3B Phase 1 (job store), and D-169 S3 are landed on the working tree; next is P3A B2, now unblocked: the regenerate primitive, the bounded turn delete, the candidate delete, and the range `history_delete` all exist); issue record: [ui-refactor-react.md](ui-refactor-react.md).
- **D-112 view pipeline macros/regex** - display-only macro/regex transform of rendered history so the view matches the prompt; see [prompting-payloads.md](prompting-payloads.md).
- **D-161 lore surface scoping (lead)** - add a `surfaces` field separate from trigger `scope`; verify per-surface trigger evaluation and baked budgets before authorizing; see [prompting-payloads.md](prompting-payloads.md).
- **D-124 transient lore cooldown** - suppress re-triggering for N turns for transient/probability entries; see [lore.md](lore.md).
- **D-121 chat lorebook save/export** - copy a chat book into a user book and export it; see [lore.md](lore.md).
- **D-010 blocking E2E CI** - pin a browser image/runner so the advisory E2E job can gate PRs; see [tooling.md](tooling.md).
- **D-015 response shapes in generated docs** - extend `docs/generated/api-requests.md` from request bodies to per-handler response types; see [tooling.md](tooling.md).
- **D-083 stored-request replay** - resend a captured provider body and show the response without persisting; see [debugging.md](debugging.md).
- **D-084 party block regeneration** - rerun the whole consecutive party tail group with a UI that names which members re-run; equals R3 of the D-169 turn model; see [chat-generation.md](chat-generation.md).
- **D-116 same-group continuation** - extend the current tail group when a reply is cut off instead of committing and re-anchoring; see [chat-generation.md](chat-generation.md).
- **D-110 image placement editing** - insert, move, group-delete, and regenerate image variants in place; see [image-history-editing.md](image-history-editing.md).
- **D-111 `/db ext` table** - namespaced chat extension rows with caps and prompt-exposure opt-in; see [actions.md](actions.md).
- **D-117 auth/security hardening** - step-up/password throttling, refresh-token overlap, family revocation, device-cookie strictness, and audit surface; see [security-hardening.md](security-hardening.md).
- **D-144 guided diagnostics** - surface the 422 `raw` tail, distinguish output-cap truncation, and offer copy/retry; see [guided-generation.md](guided-generation.md).
- **D-158 guided content scopes** - chain guided character generation from a universe result and add a guided lorebook scope; see [guided-generation.md](guided-generation.md).
- **D-153 R-211 image stage** - one `Native`/two-step image stage with explicit hooks; see [images.md](images.md).
- **D-088 universe Images tab UX** - bulk import, in-place edit, bulk tags/presets, drag reorder, and generated-image history; see [images.md](images.md).
- **D-113 image delivery/hosting** - static image host and links instead of pushed bytes; see [images.md](images.md).
- **D-134 image textgen piggybacking** - derive the prompt from the chat payload prefix; see [images.md](images.md).
- **D-166 UI layout and save state (LOCKED contract)** - unbury primary actions, show pending unsaved changes, collapse duplicate action bars, apply hierarchy/Gestalt rules; locked by [ui-integration-lock.md](ui-integration-lock.md) and implemented by P4A/P4B under D-167; see [ui-layout-save-state.md](ui-layout-save-state.md).
- **D-169 message/turn flow** - model LOCKED (M-1..M-21, R1-R6, TR-1..TR-16, F1-F25); server plan signed (S1-S5, AMD-1..AMD-7, O-1..O-11, review R-1..R-9); server implementation is authorized as part of the D-167 program and phase-gated: S1 with P3A B1, S2 with P3B Phase 1, S3 with P3A B2, remaining phases before cutover; S1, S2, and S3 are landed on the working tree, so the next gate is P3A B2; see [chat-turn-flow-position.md](chat-turn-flow-position.md), [chat-turn-server.md](chat-turn-server.md), and [ui-refactor-roadmap.md](ui-refactor-roadmap.md) P6.
- **D-170 settings IA + collection-scale editors (LOCKED contract)** - compression split (system endpoint/model/residency, profile browser, chat browser-only; provider ownership unchanged), profile Defaults page, Chat Config merge, scalable quick-reply/regex editors; locked by [ui-integration-lock.md](ui-integration-lock.md) and implemented by P4A/P4B under D-167; companion eviction is a dependency; see [settings-ia-reorg.md](settings-ia-reorg.md).
- **D-172 UI state store redesign** - reviewer-authorized replan of the per-UI state store: rows addressed `(ui_id, namespace, key, scope)` where namespace is the concern group, per-row revisions and RFC 7396 merge patches, one row cap and one byte cap per UI plus the profile total, entity-scope cleanup, one store per row on the client; supersedes `ui-host.md` 8, `ui-foundation.md` R-1/R-2, `ui-editor-shell.md` 5.5, and `ui-remaining-surfaces.md` D-15/D-16, 8.4/8.5, R-2/R-14/R-22/R-23; see [ui-state-store.md](ui-state-store.md).

## Deferred

- **D-087 Windows companion bundling** - embed Python plus a prebuilt venv, or a frozen/venv-zip alternative; see [packaging.md](packaging.md).
- **D-107 sharing repository naming** - deterministic `[prefix]_name_[user].json` names; see [sharing.md](sharing.md).
- **D-119 retrieval scoring** - BM25/RRF/vector corpus and trigger semantics; see [retrieval.md](retrieval.md).
- **D-031 retrieval + websearch** - BM25 corpus/IDF, vector search, RRF fusion, and a websearch tool; `textmatch` is the prerequisite; see [retrieval.md](retrieval.md).
- **D-005 TTS pipeline** - provider adapter plus queue runner per the saved spec; provider/transport choice is still open; see [tts.md](tts.md).
- **D-106 SillyTavern card import** - PNG tEXt and JSON V2/V3 cards mapped into universe/scenario/greeting/lore shapes with a review step; see [import.md](import.md).
- **D-056 character expressions** - parse an expression trigger and select a tagged gallery image using the D-052 parser; see [actions.md](actions.md).
- **D-038 chat sharing bundle** - export a chat as `chat_<Name>.tar.zst` on top of branching; lowest priority; see [sharing.md](sharing.md).
- **D-052 action framework remainder** - the Risor scripting seam and new action handlers; registry, `/db`, and `/lastreply` exist; see [actions.md](actions.md).
- **D-141 connection settings export/import** - JSON export/import with write-only secrets and collision rules; see [connections.md](connections.md).
- **Context size backfill + server requirement** - fill blank chat connection context sizes from model max/32768, then reject blank at the API and remove the legacy 48000 MCW fallback; needs its own plan before implementation.
- **D-162 model metadata fallback** - cached LiteLLM snapshot is the only source; add a `litellm.get_model_info` then models.dev fallback for same-day releases; overlaps the item above; see [model-info-fallback.md](model-info-fallback.md).
- **D-163 non-blocking compressor startup** - stop boot from waiting on the optional companion sidecar and surface its health to the admin; see [startup-nonblocking-companion.md](startup-nonblocking-companion.md).
- **D-164 landing new-chat tagging** - new-chat selection is template-only; reuse the universe page tag system and add most-instruction/most-scenario sorts; see [landing-new-chat-tagging.md](landing-new-chat-tagging.md).
- **D-165 universe favorites/tags/sorts** - star favorites pinned on top, operator-managed tag filters defaulting to all, name and created-date sorts; see [universe-favorites-tags-sort.md](universe-favorites-tags-sort.md).
- **D-168 admin controls UI** - restart, apply listen change, kick all users, and companion controls, including restart supervision semantics; see [admin-controls-ui.md](admin-controls-ui.md).
- **D-171 Connect-Go RPC lead** - typed RPC/generated TS client beside REST; must reuse the existing auth/space-open path and teach docsgen before shipping; see [ui-refactor-react.md](ui-refactor-react.md).
