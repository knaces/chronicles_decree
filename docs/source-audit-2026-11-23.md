# Source audit - 2026-11-23

Focused, read-only review of the current working tree after the party
trigger-mode work. **No product code was changed by this audit.** It records
current blockers, prompt/party risks, and the large deferred items that still
deserve a project-sized treatment.

## Current working-tree blocker

| ID | Finding | Where |
|---|---|---|
| A-01 | `npm run build` fails type-check: `lorebook-entry-editor.ts` still reads/writes `spec.match_cooldown`, but `match_cooldown` was removed from `LorebookSpec` by D-124. This is an uncommitted, unrelated workspace change; it is not part of D-115. | `webui/app/src/components/library/lorebook-entry-editor.ts:537-538` |

## Party and prompt findings

| ID | Finding | Risk |
|---|---|---|
| P-01 | Single and grouped party calls now share one `<turn>` parser. A single reply without a block still falls back to the raw text; an empty block, a mismatched block, or regex-emptied text skips the turn. | Low: covered by `TestPartySingleTurnParsing`; keep the fallback explicitly documented. |
| P-02 | Sticky mode swaps the top instruction to `single_sticky`/`group_sticky`; piggyback calls use `post_instruct_piggyback`. All six instruction fields are appendable and exposed under Party generation → Instruction sets. | Medium: the same `<turn>` format is repeated across single/group/sticky/piggyback text. That duplication is intentional for cache salience, but edits must update every applicable field. |
| P-03 | `space.seedProfileDefaults` backfills the new instruction fields one by one (`SingleSticky`, `GroupSticky`, `PostInstructPiggyback`). A future prompt field needs another special case. | Medium: maintainability; consider a generic "merge missing shipped fields into the stored snapshot" pass. |
| P-04 | Offstage remains a selection/sticky variable only. `# Party`, G5 character lore, and `active_party` lore still include enabled offstage members. | Intended by D-115. Docs must not imply prompt absence. |
| P-05 | Party keyword triggers have no score path; only keywords/toggle/probability/cadence exist. "Keyword/score" in the mode description remains aspirational until D-119. | Low now; becomes visible when score matching lands. |
| P-06 | Promptbook post-scoped instructions (D-126) cannot be added without touching `splitUniversePayload`: a new volatile source must be recognized and filtered per generation surface, or it falls into the cached prefix and leaks into party prompts. | Medium: design plan is recorded in `plans/promptbook-post-instructions.md`; do not implement before scope/order are confirmed. |

## Large pending issues

These are the project-sized items still open in `deferred.md` plus the current
audit findings, grouped by the kind of risk they carry.

### Correctness / reliability / security

| Item | Why it is large |
|---|---|
| **D-117 auth hardening** | Refresh-token overlap behavior, revoke-all on password reset, session/device audit, key rotation, and lifetime policy. Needed before any real multi-user deployment. |
| **D-110 image placement editing** | Images are display rows with positions but no move/insert/group-delete routes; regeneration appends variants. History editing is incomplete. |
| **D-116 same-group continuation** | `continue` commits the open group and starts a new one; truncated replies cannot be extended in place. |
| **D-124 transient lore cooldown** | Transient/probability entries can re-fire every pull; there is no last-fired state. |
| **A-01 working-tree type-check break** | The WebUI build is blocked until the stale `match_cooldown` reference is removed or the field is deliberately restored. |

### Prompt quality / cache

| Item | Why it is large |
|---|---|
| **D-119 retrieval scoring** | `score_match` persists but BM25 is a single-document term-frequency gate (no corpus/IDF), `b` is inert, RRF is unused, and vector retrieval is never queried. This is the biggest remaining prompt-quality gap. |
| **D-126 promptbook post instructions** | Needs placement/scope metadata, storage/API/UI/sharing changes, and per-surface payload filtering without breaking the piggyback prefix. |
| **D-052 remaining action framework** | The registry/`/db`/`/lastreply` slices landed, but the Risor scripting seam and new action handlers are still open. |
| **P-02/P-03 instruction duplication and snapshot backfill** | Not a feature, but a maintenance hazard for future prompt fields. |

### Content / onboarding

| Item | Why it is large |
|---|---|
| **D-106 SillyTavern card import** | PNG tEXt + JSON V2/V3 mapping to universe cards, scenarios, starters, and world info. High onboarding value. |
| **D-103 guided universe chain** | Multi-artifact guided session (universe + scenarios + characters + lorebook) with review/assembly state. |
| **D-056 character expressions** | Tagged galleries exist; there is no LLM expression trigger or UI selection path. |
| **D-088 universe Images tab** | Bulk import/edit, tag presets, drag order, generated-image history. |

### History / media / sharing

| Item | Why it is large |
|---|---|
| **D-111 `/db ext` extension table** | Namespaced structured state with schemas, caps, and prompt-exposure opt-in. |
| **D-112 view pipeline macros/regex** | Display-only macros/regex so rendered history matches the transformed prompt. |
| **D-113 image delivery/hosting** | Static image links instead of pushing bytes; storage/delivery redesign. |
| **D-121 chat lorebook export** | Copy a chat book to a user book and export it. |
| **D-038 chat sharing** | Chat bundle sharing (`turns`, cast, images, lorebook, state). |
| **D-107 sharing repository naming** | Deterministic `[prefix]_name_[user].json` names for a server-mediated repository. |

### Ops / packaging / UI

| Item | Why it is large |
|---|---|
| **D-005 TTS** | Provider interface and a `tts` job runner are still a stub. |
| **D-087 Windows companion installer** | Bundling Python/wheels or a frozen sidecar, signing, size, and refresh cadence. |
| **D-010 blocking E2E** | The smoke job is advisory/manual; a pinned browser runner is still needed. |
| **D-118 menu restructure** | Move Generation out of Settings into a top-level page and reorder both menus. |
| **D-083 stored-request replay** | Needs a raw-body passthrough and provider response parsing. |
| **D-084 block-level party regeneration** | Re-run the whole party tail group instead of one member. |

## Recommended focus order

1. **A-01** - restore the WebUI type-check; it blocks every build.
2. **D-117** - auth/session hardening before any multi-user exposure.
3. **D-119** - retrieval/scoring; it is the largest remaining prompt-quality gap.
4. **D-126** - promptbook post scoping once the open design questions are
   answered (scope vocabulary, order, migration).
5. **D-110** - image placement/editing, then **D-116** if truncated replies are
   common.
6. **D-106** - SillyTavern import as the highest-value content onboarding item.
7. **D-103** - guided chain after the card/import contracts settle.
8. **D-005 / D-087 / D-010** - release/ops work when packaging is in scope.

## Notes

- This audit did not re-verify the entire 2026-11-22 audit. Items already marked
  resolved there are treated as closed.
- The promptbook post-scoping design questions are recorded in
  `plans/promptbook-post-instructions.md`; implementation should wait for
  answers.
