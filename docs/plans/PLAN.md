# Plan

Only `## Active` authorizes work; `## Deferred` holds leads to verify against code. Each item links to its open-work detail.

## Active

- **D-005 TTS pipeline** - provider adapter plus queue runner per the saved spec; provider/transport choice is still open; see [tts.md](tts.md).
- **D-010 blocking E2E CI** - pin a browser image/runner so the advisory E2E job can gate PRs; see [tooling.md](tooling.md).
- **D-015 response shapes in generated docs** - extend `docs/generated/api-requests.md` from request bodies to per-handler response types; see [tooling.md](tooling.md).
- **D-031 retrieval + websearch** - BM25 corpus/IDF, vector search, RRF fusion, and a websearch tool; `textmatch` is the prerequisite; see [retrieval.md](retrieval.md).
- **D-038 chat sharing bundle** - export a chat as `chat_<Name>.tar.zst` on top of branching; lowest priority; see [sharing.md](sharing.md).
- **D-052 action framework remainder** - the Risor scripting seam and new action handlers; registry, `/db`, and `/lastreply` exist; see [actions.md](actions.md).
- **D-056 character expressions** - parse an expression trigger and select a tagged gallery image using the D-052 parser; see [actions.md](actions.md).
- **D-083 stored-request replay** - resend a captured provider body and show the response without persisting; see [debugging.md](debugging.md).
- **D-084 party block regeneration** - rerun the whole consecutive party tail group with a UI that names which members re-run; see [chat-generation.md](chat-generation.md).
- **D-088 universe Images tab UX** - bulk import, in-place edit, bulk tags/presets, drag reorder, and generated-image history; see [images.md](images.md).
- **D-106 SillyTavern card import** - PNG tEXt and JSON V2/V3 cards mapped into universe/scenario/greeting/lore shapes with a review step; see [import.md](import.md).
- **D-110 image placement editing** - insert, move, group-delete, and regenerate image variants in place; see [image-history-editing.md](image-history-editing.md).
- **D-111 `/db ext` table** - namespaced chat extension rows with caps and prompt-exposure opt-in; see [actions.md](actions.md).
- **D-112 view pipeline macros/regex** - display-only macro/regex transform of rendered history so the view matches the prompt; see [prompting-payloads.md](prompting-payloads.md).
- **D-116 same-group continuation** - extend the current tail group when a reply is cut off instead of committing and re-anchoring; see [chat-generation.md](chat-generation.md).
- **D-117 auth/security hardening** - step-up/password throttling, refresh-token overlap, family revocation, device-cookie strictness, and audit surface; see [security-hardening.md](security-hardening.md).
- **D-121 chat lorebook save/export** - copy a chat book into a user book and export it; see [lore.md](lore.md).
- **D-124 transient lore cooldown** - suppress re-triggering for N turns for transient/probability entries; see [lore.md](lore.md).
- **D-127 instruction scoping** - generalize the D-126 surface scope into one instruction-scope contract; see [prompting-payloads.md](prompting-payloads.md).
- **D-135 engine-built short-payload shapes** - give party-short/universe-reaction/image-textgen their own engine payload profile; see [prompting-payloads.md](prompting-payloads.md).
- **D-140 upstream provider picker** - replace the free-text provider slug with a cached per-protocol provider list; see [connections.md](connections.md).
- **D-141 connection settings export/import** - JSON export/import with write-only secrets and collision rules; see [connections.md](connections.md).
- **D-143 seed-update notification** - prompt once per shipped version with a diff and a persistent accept/skip; see [defaults-seeds.md](defaults-seeds.md).
- **D-144 guided diagnostics** - surface the 422 `raw` tail, distinguish output-cap truncation, and offer copy/retry; see [guided-generation.md](guided-generation.md).
- **D-151 `/defaults` dead wiring** - delete the duplicate space/profile handler/mount and add a production routing test; see [defaults-seeds.md](defaults-seeds.md).
- **D-153 R-211 image stage** - one `Native`/two-step image stage with explicit hooks; see [images.md](images.md).
- **D-157 connection quick set** - compact per-type profile connection defaults in the connection surfaces; see [connections.md](connections.md).
- **D-158 guided content scopes** - chain guided character generation from a universe result and add a guided lorebook scope; see [guided-generation.md](guided-generation.md).
- **Guided universe UX report** - dual-panel generation, concurrent scenario/greeting drafts, and autosave; see [guided-generation.md](guided-generation.md).
- **Stream and swipe integrity report** - clean `<pre`/reply blocks mid-stream and keep committed swipes in their group; see [chat-generation.md](chat-generation.md).

## Deferred

- **D-073 connection row redesign** - name-as-title/id-as-meta rows and the full IA redesign; see [connections.md](connections.md).
- **D-087 Windows companion bundling** - embed Python plus a prebuilt venv, or a frozen/venv-zip alternative; see [packaging.md](packaging.md).
- **D-107 sharing repository naming** - deterministic `[prefix]_name_[user].json` names; see [sharing.md](sharing.md).
- **D-113 image delivery/hosting** - static image host and links instead of pushed bytes; see [images.md](images.md).
- **D-119 retrieval scoring** - BM25/RRF/vector corpus and trigger semantics; see [retrieval.md](retrieval.md).
- **D-134 image textgen piggybacking** - derive the prompt from the chat payload prefix; see [images.md](images.md).
- **D-138 system-wide defines materialization** - visible seeded defaults with provenance and reset; see [defaults-seeds.md](defaults-seeds.md).
- **R-216 store-backed panels** - verify panel state ownership before authorizing; see [ui-work.md](ui-work.md).
- **Chat sync refactor lead** - verify the TurnManager/parent_id proposal against the current draft model; see [chat-sync-refactor.md](chat-sync-refactor.md).
