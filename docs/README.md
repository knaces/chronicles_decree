# Documentation

Start with **[ARCHITECTURE.md](../ARCHITECTURE.md)** (Tier 1: package map,
dependency direction, request lifecycle, prompt order) and
**[subsystems/](subsystems/)** (Tier 2: one current-state page per subsystem).
`readme.md` at the repository root is the conceptual overview and may lag; it is
not the implementation reference.

This folder holds four kinds of material:

- **Current state** — `ARCHITECTURE.md` + `subsystems/`: what the code does now.
  Edited in place when behavior changes.
- **Curated guides** — setup, deploy, testing, sharing, auth, routing, UI
  component catalog, theming. Explanatory, linked from the tiers, never a second
  copy of them.
- **Generated facts** — `generated/`: extracted from code and the live schema.
  Do not edit; regenerate with `scripts/docs.ps1` / `scripts/docs.sh`.
- **History** — `plans/` (active work), `deferred.md` (open items only),
  `history.md` (recent milestones), and `archive/` ([policy](archive/README.md);
  never read unless explicitly asked). Resolved deferred rows and history
  entries before 2026-11-22 live under `archive/`.

## Start here

| Doc | Purpose |
|---|---|
| [../ARCHITECTURE.md](../ARCHITECTURE.md) | Tier 1: packages, dependency rules, storage tiers, request lifecycle, prompt order |
| [subsystems/README.md](subsystems/README.md) | Tier 2 index: storage, providers, chat, prompting, generation, libraries, HTTP, security, UI, configuration |
| [scrollcache.md](scrollcache.md) | Detailed ScrollCache summary: rebuild vs append, budget + fit policy, lore/appends/transient, identity caches |
| [sharing.md](sharing.md) | Export/import bundles and the shared folder |
| [deploy.md](deploy.md) | Linux build, systemd install, configuration, backup/upgrade |
| [versioning.md](versioning.md) | Build, schema, sharing-format, and API version rules; the pre-1.0 → 1.0 compatibility boundary |
| [ui-components.md](ui-components.md) | The shared UI component catalog, decision table, reuse rules, and component authoring checklist |
| [theming.md](theming.md) | Token pipeline, style layers, profile theme config, and shadow-DOM rules |
| [../companion/README.md](../companion/README.md) | Python LLMLingua-2 compression companion: install, models, loopback protocol |
| [performance.md](performance.md) | Pull windows, virtual scroller, benchmarks |
| [testing.md](testing.md) | Test layers, commands, coverage, E2E harness |
| [history.md](history.md) | Phase milestones and key decisions; chronology, never a spec |
| [deferred.md](deferred.md) | Deferred work with stable IDs and triggers |
| [temporary-code.md](temporary-code.md) | TODOs, stubs, shims, and removal criteria |
| [scratchpad.md](scratchpad.md) | Ephemeral working notes; never authoritative |

### Legacy pages (fold pending)

Older narratives that predate the Tier 2 split. They are unverified, are not the
answer to "what does the code do now", and carry a banner naming their canonical
owner. Consult the subsystem page first; use a legacy page only for detail the
subsystem page does not yet cover.

| Doc | Canonical owner |
|---|---|
| [systems.md](systems.md) | `ARCHITECTURE.md` + `subsystems/*` (per section) |
| [agent-reference.md](agent-reference.md) | `AGENTS.md` + `ARCHITECTURE.md` |
| [database.md](database.md) | `subsystems/data.md` + `generated/database.md` |
| [auth.md](auth.md) | `subsystems/security.md` |
| [routing.md](routing.md) | `subsystems/http.md` |

## Plans and remaining work

Plans are working documents. Every plan opens with a status line (`active`,
`landed`, `implemented`, `partially landed`, `deferred`, or
`historical`/`superseded`). Landed and implemented plans stay as design records
and stop being edited; retired execution records move to `docs/archive/`.
Current open work is tracked as `D-###` items in
[deferred.md](deferred.md); a plan document is not required for a deferred
item. The session queue (active and deferred) is
[plans/PLAN.md](plans/PLAN.md).

### Remaining work

| Plan | Status | What is left |
|---|---|---|
| [plans/tts.md](plans/tts.md) | Deferred (low priority) | D-005 text-to-speech: provider/transport choice, `tts` connection, provider registry, job path, playback UI, settings. |
| [plans/llm-instruction-parse.md](plans/llm-instruction-parse.md) | Landed 2026-11-22 | The `action` registry with `<db>` is live; expressions (D-056), trackers, and the Risor scripting seam remain. The retired `<state>` block was removed (D-125); the COT anchor moved to a seeded from-provider rule. |
| [plans/stream-actions-and-db.md](plans/stream-actions-and-db.md) | Phases 1-8 landed 2026-11-22 | Two-section rule model + engine + block groups + editor + per-chat disable + image seed + per-stream gate + boundary find-on-span + reply-context macros + `/db`/`/lastreply` + `<db>` action/toggle + COT migration are live. D-111/D-112/D-113 remain separate. |
| [plans/debugging-improvements.md](plans/debugging-improvements.md) | Mostly landed | Stored-request replay (D-083) remains; error boundary, diagnostic bundle, correlation IDs, and runtime visibility landed. |
| [plans/entity-images.md](plans/entity-images.md) | Phase 1 + generated images landed | D-088 bulk import/edit, tag presets, drag reorder, and generated-image history remain. |
| [plans/image-history-editing.md](plans/image-history-editing.md) | Deferred (2026-11-22) | D-110 chat-image placement: insert at a point, move across turns, group delete, regenerate in place, and a single/gallery viewer using the real `position` scale. |
| [plans/promptbook-post-instructions.md](plans/promptbook-post-instructions.md) | Implemented 2026-11-23 | D-126 promptbook post placement and per-surface scope (`user`/`party`/`universe`), with the shipped Image trigger and User agency as post/user presets. |
| [plans/data-structure.md](plans/data-structure.md) | Phases 0-3 landed | Phase 4: remove the legacy single-file defaults loader; decide on `CHRONICLES_DEFAULTS_DIR`. |
| [plans/guided-stepper.md](plans/guided-stepper.md) | Implemented 2026-11-24; D-147 landed 2026-11-25 | Greeting-free scenario scope, shared `GuidedStepBase` step bodies, two-step G.Add, and the universe wizard on `ui-stepper`; `guided-chain` was removed. |
| [plans/scoped-configuration.md](plans/scoped-configuration.md) | Complete 2026-11-25 | C0 inventory, C1 contract, C2 seed machinery/UI, C3 prompt + Scroll + compression materialization (profile v20 removed `profile_defaults`), C4 duplicate removal, C5 `GET /profile/effective` + editor provenance (CO-16/CO-19 resolved), C6 seed lifecycle/outdated-notice tests + per-family effective/absence tests + last client baselines removed (`defaultImageSettings`, `connectionSelectOptions`). `CO-25` resolved 2026-11-25 (flat lorebook matcher fields deleted; `match` is the only block), D-155 resolved 2026-11-25 (`app.starter`; guided content scopes moved to D-158). Absorbs D-145, D-148, D-151, D-155, D-156. |
| [plans/ui-system.md](plans/ui-system.md) | Active; U2 landed 2026-11-25 | One component vocabulary: text select/picker, field/label, tabs/panels, dynamic dialog, toast, toggle variants, reorder, display list, slider, and shared overlay positioning/focus. U2 (`ui-picker` replacing select/multiselect) and D-147 (`GuidedStepBase`) landed; remaining work is the D-146 label/native-select sweep and the later U-phases. Absorbs D-139, D-146, D-147. |
| [plans/correctness-hardening.md](plans/correctness-hardening.md) | Landed 2026-11-25; refactors deferred | H1/H2/H4/H5/H6 behavior and cleanup slices are closed. No open bug slices; `R-208`, `R-215`/`R-216`, and the H3 refactors are recorded as deferred (see H5 and the plan's deferred section). Absorbs D-152, D-153. |
| [plans/server-seams.md](plans/server-seams.md) | P1–P8 landed 2026-11-25 | `R-211`: one image `Native`/two-step stage with explicit hooks (needs the prompt/negative ordering decision). The shared identity, lore headers, image options/output cap, focus table, local-host predicate, party connection choice, stream helper, and capability predicates are live. |
| [plans/documentation-refactor.md](plans/documentation-refactor.md) | Partially landed 2026-11-24; archive hygiene + QA 2026-11-25 | Done: `ARCHITECTURE.md`, `subsystems/` skeleton + index, archive no-read policy, `AGENTS.md` split (~182 KB → ~18 KB), `subsystems/configuration.md`, resolved-row + history archive split, legacy banners, and a manual relative-link/index pass. Left: per-page verification passes, folding the legacy narratives, guide/reference consolidation, automated QA checks. New D-154. |
| [plans/config-ownership.md](plans/config-ownership.md) | Absorbed 2026-11-24 | D-145 detail: the `CO-*` inventory, owner map, and consolidation slices. Keep as the audit appendix for [plans/scoped-configuration.md](plans/scoped-configuration.md). |

Other open items in [deferred.md](deferred.md) without a dedicated plan:
D-031 retrieval/websearch, D-038 chat bundles (the only gap left in the sharing
design), D-056 expressions, D-084 block party regeneration, D-087 Windows
companion installer, D-106 SillyTavern card import, and D-107 sharing
repository naming.

### Landed or implemented design records

| Plan | Status | Scope |
|---|---|---|
| [plans/foundation-replan.md](plans/foundation-replan.md) | Closed 2026-11-22 | Lifecycle integrity, identity/override rules, one screen/handler mechanism, compartmentalization, shipped gaps, and the optional feature track. Foundation sequence complete; open deferrals live in `deferred.md`. |
| [plans/foundation-hardening.md](plans/foundation-hardening.md) | Landed (2026-11-19 to 2026-11-21) | Execution record: doc/status reconciliation, verified CRUD removal, gallery atomicity, prepared-prompt path, bundle integrity, copy/route helpers, reaction builder, combobox core, server/UI compartmentalization, shipped-gap UX, deferred-feature first slices. |
| [plans/refactors.md](plans/refactors.md) | Landed/closed 2026-11-22 | R1 command bus + shortcuts, R2 component directories, R3 design tokens, R4 listener-consistency audit. |
| [plans/ui-picker.md](plans/ui-picker.md) | Landed 2026-11-25 | One `ui-picker`/`ui-picker-option` replaced `ui-select`/`ui-multiselect` across all consumers (single, multi, editable, tags; virtual rows, icons, actions). |
| [plans/entity-imagine-async.md](plans/entity-imagine-async.md) | Landed 2026-11-25 | Entity Imagine executes with the admitted `job.gen`, returns `202 {job}`, and the gallery polls profile-scoped `GET /jobs/{jobID}` and refreshes the entity. |
| [plans/profile-definitions.md](plans/profile-definitions.md) | Resolved 2026-11-22 | Profile prompt snapshot, starter/reload picker, universe cards in `profile.db` with folder migration, media-index galleries, reset keeping connections, configurable SQLite synchronous mode. |
| [plans/scroll-budget.md](plans/scroll-budget.md) | Implemented | Hard requirements (INSTRUCT/CT/MRT/LB) then a context-scaled AT split (V/C/R/S), Simple/Traditional/Advanced modes, budget payload, segmented context bar. |
| [plans/scrollcache-identity.md](plans/scrollcache-identity.md) | Implemented | Per-chat+connection cache identity, TTL/death, cache hints, grouping, close staleness. Window arithmetic superseded by `scroll-budget.md`. |
| [plans/party-generation.md](plans/party-generation.md) | Implemented (authoritative) | Party vs universe generation: connection identity, payload order, reaction modes, wrappers/pacing/post/final rules, entity personality/example. |
| [plans/guided-scenario.md](plans/guided-scenario.md) | Implemented 2026-11-24 | D-142 scenario G.Add: purpose/frame + references (full universe, optional lore/cast, up to 3 random scenarios) + schematic + brief, connection picker, live payload count, Include toggles, review/Add/Back, top-right X. |
| [plans/guided-scopes.md](plans/guided-scopes.md) | Server/template implemented; UI superseded | Scope templates (universe/scenario/greeting), `{{NAME}}`/`{{IF FLAG:...}}`/`{{IF UR:...}}`, profile-editable guides, one artifact per request. The first chain overlay was removed; the stepper wizard/two-step G.Add live in `guided-stepper.md`. |
| [plans/history-search.md](plans/history-search.md) | Implemented 2026-11-22 | Per-chat FTS5 index, profile/chat `GET /search`, merged history-browser search (single this-chat/all-chats toggle), and an inline `/search` panel for quick in-chat hits. |
| [plans/identity-and-sharing.md](plans/identity-and-sharing.md) | Implemented | Creation-time date-code prefixes, display stripping, slot allocation, version upgrades, the zstd group-folder contract, manifest integrity, and gallery assets. Chat bundles remain D-038. |
| [plans/context-screen.md](plans/context-screen.md) | Landed 2026-11-17 | Context inspector tabs, per-chat window/RB budget, chat compression override, trigger-evaluation caching. |
| [plans/instruct-grouping.md](plans/instruct-grouping.md) | Landed 2026-11-17 | Paired delimiters around the four core prompt groups. |
| [plans/macros.md](plans/macros.md) | Landed 2026-11-17 | `{{user}}`, `{{universe}}`, `{{party}}`, `{{allparty}}`, `{{allnotuser}}`, `{{firstnotuser}}`, `{{self}}`. |
| [plans/quick-replies.md](plans/quick-replies.md) | Landed 2026-11-17 | Profile snippets, slash shortcuts, autocomplete, Settings tab. |

### Reference

| Plan | Status | Use |
|---|---|---|
| [plans/roadmap.md](plans/roadmap.md) | Inventory reference | Four tracks (`FEAT`/`QUAL`/`GEN`/`CMP`) and the verified baseline. Its wave sequencing is historical; there is no active sequence. |

## Audits

| Doc | Scope |
|---|---|
| [source-audit-2026-11-24.md](source-audit-2026-11-24.md) | Active. Software analysis for defects, reimplementation/duplicated foundations (UI component library, config parsers/defaults), and illogical parallel designs. Seeds `CO-01..CO-29` for the config-ownership audit (D-145); no product code changed. |
| [archive/audits/](archive/audits/) | Retired audits (2026-11-22, 2026-11-23, 2026-11-23b): evidence only, never current behavior. Their open work was promoted to `D-###` items and the plans; the findings themselves are not maintained. |

A new audit goes here as an active file; once its findings are promoted or closed
it moves to `archive/audits/` and is not edited again.

## Generated docs

| Doc | Contents |
|---|---|
| [generated/database.md](generated/database.md) | Final tables, columns, indexes, foreign keys, schema versions |
| [generated/defaults.md](generated/defaults.md) | Shipped defaults key reference (type, source file, effective value) |
| [generated/routes.md](generated/routes.md) | HTTP routes with handlers/source lines; frontend window/overlay kinds, child-window elements, and Settings/chat-settings tab catalogs |
| [generated/api-requests.md](generated/api-requests.md) | Per write route: the decoded request type and its exported fields (JSON name, type, doc) |
| [generated/packages.md](generated/packages.md) | Package inventory, internal imports, Mermaid graph |
| [generated/tests.md](generated/tests.md) | Go and webui test inventory |
| [generated/temporary-code.md](generated/temporary-code.md) | Marker registry with file:line |

## Rules

1. **Never hand-edit `docs/generated/`.** Change the source and regenerate.
2. Generated output must be deterministic; there are no timestamps.
3. Curated docs link to generated facts instead of copying tables.
4. `scratchpad.md` is pruned at phase boundaries; promoted notes move into a
   curated doc or the deferred list.
5. Update `history.md` and `deferred.md` at the end of a phase, not per commit.
   Keep `deferred.md` open-only: resolved `D-###` rows move to
   `archive/deferred-resolved.md`.
6. Mark temporary code with a removal condition. The generated registry finds
   `TODO`, `FIXME`, `XXX`, `HACK`, and known stub markers.
7. Current behavior is canonical in `ARCHITECTURE.md` + `docs/subsystems/`.
   `readme.md` is the conceptual overview and may lag; when they disagree, fix
   the canonical page first and the readme when convenient.
8. Version changes follow [versioning.md](versioning.md): bump the code
   constant/schema version, then the docs; the version is never a doc-only edit.
9. Extend the existing control before adding a parallel surface. If a request
   names an existing field, list, panel, or route, merge into it; a new
   component/overlay/window for the same concept needs an explicit question
   first.
10. Replace, never append: a behavior change edits the owning page in place and
    never adds an "update" section. `archive/` is never read or searched unless
    the user explicitly asks for historical evidence.

## Commands

```bash
# from the repo root
./scripts/docs.sh            # regenerate docs/generated
./scripts/docs.sh --check    # verify committed generated docs are current
./scripts/check.sh           # gofmt/vet/test+coverage/lint/docs + webui tsc/tests/build
./scripts/e2e/run.sh         # optional CDP browser smoke (built package + Edge/Chrome)
./scripts/backup.sh          # VACUUM INTO backup + manifest
```

PowerShell:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\docs.ps1
powershell -ExecutionPolicy Bypass -File .\scripts\docs.ps1 -Check
powershell -ExecutionPolicy Bypass -File .\scripts\check.ps1
```

## Archive

[`archive/`](archive/README.md) is Tier 3: historical evidence only, never
current behavior, and it is not read or searched unless the user explicitly asks
for history. It holds closed execution records
([foundation-consolidation](archive/foundation-consolidation.md),
[wave-1](archive/wave-1.md)), retired audits, superseded designs
([priority-audit](archive/priority-audit.md),
[scroll-context-profiles](archive/scroll-context-profiles.md)), the resolved
deferred rows ([deferred-resolved.md](archive/deferred-resolved.md)), and history
entries before 2026-11-22
([logs/2026-11-foundation.md](archive/logs/2026-11-foundation.md)). Landed plans
and closed audits move there once their invariants are extracted into
`subsystems/`.
