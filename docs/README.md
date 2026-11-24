# Documentation

`readme.md` at the repository root is canonical for structure and design. This
folder holds the working documentation set:

- **Curated docs** explain intent, flows, decisions, and ownership. They are
  edited by hand when behavior or direction changes.
- **Generated docs** are facts extracted from code and the live schema. Do not
  edit them; regenerate with `scripts/docs.ps1` / `scripts/docs.sh`.
- **Archive** holds retired material for historical context only.

## Start here

| Doc | Purpose |
|---|---|
| [agent-reference.md](agent-reference.md) | Repo map, commands, environment quirks, where to change things |
| [auth.md](auth.md) | Modes, accounts, sessions, per-profile spaces, LAN |
| [sharing.md](sharing.md) | Export/import bundles and the shared folder |
| [deploy.md](deploy.md) | Linux build, systemd install, configuration, backup/upgrade |
| [versioning.md](versioning.md) | Build, schema, sharing-format, and API version rules; the pre-1.0 → 1.0 compatibility boundary |
| [ui-components.md](ui-components.md) | The shared UI component catalog, decision table, reuse rules, and component authoring checklist |
| [theming.md](theming.md) | Token pipeline, style layers, profile theme config, and shadow-DOM rules |
| [systems.md](systems.md) | Conceptual subsystems, request/reply flows, prompt order |
| [scrollcache.md](scrollcache.md) | Authoritative ScrollCache summary: rebuild vs append, budget + fit policy, lore/appends/transient, identity caches |
| [../companion/README.md](../companion/README.md) | Python LLMLingua-2 compression companion: install, models, loopback protocol |
| [database.md](database.md) | SQLite tiers, lifecycle, migrations, table ownership |
| [routing.md](routing.md) | HTTP/SSE/static routing and frontend URL/window routing |
| [performance.md](performance.md) | Pull windows, virtual scroller, benchmarks |
| [testing.md](testing.md) | Test layers, commands, coverage, E2E harness |
| [history.md](history.md) | Phase milestones and key decisions |
| [deferred.md](deferred.md) | Deferred work with stable IDs and triggers |
| [temporary-code.md](temporary-code.md) | TODOs, stubs, shims, and removal criteria |
| [scratchpad.md](scratchpad.md) | Ephemeral working notes; never authoritative |

## Plans and remaining work

Plans are working documents. Every plan opens with a status line (`active`,
`landed`, `implemented`, `partially landed`, `deferred`, or
`historical`/`superseded`). Landed and implemented plans stay as design records
and stop being edited; retired execution records move to `docs/archive/`.
Current open work is tracked as `D-###` items in
[deferred.md](deferred.md); a plan document is not required for a deferred
item.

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
| [plans/guided-stepper.md](plans/guided-stepper.md) | Implemented 2026-11-24 | Greeting-free scenario scope, shared guided step bodies, two-step G.Add, and the universe wizard on `ui-stepper`; `guided-chain` was removed. |
| [plans/config-ownership.md](plans/config-ownership.md) | Deferred (large) 2026-11-24 | D-145: inventory and consolidate every duplicated/second-owner configuration value across connection, profile, chat, universe, defaults, image, Scroll, party, jobs, and the WebUI. |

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
| [source-audit-2026-11-22.md](source-audit-2026-11-22.md) | Whole-repository read-only review: unimplemented/deferred behavior, bugs, logic inconsistencies, doc drift, and refactoring opportunities. Findings use `SA-*`-style section IDs; nothing is promoted to `D-###` until accepted. |
| [source-audit-2026-11-23.md](source-audit-2026-11-23.md) | Focused follow-up: working-tree build blocker, party/promptbook findings, and the large pending issues still open after the party trigger-mode work. |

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
6. Mark temporary code with a removal condition. The generated registry finds
   `TODO`, `FIXME`, `XXX`, `HACK`, and known stub markers.
7. `readme.md` remains canonical. If a curated doc and `readme.md` conflict,
   fix `readme.md` first, then the curated doc.
8. Version changes follow [versioning.md](versioning.md): bump the code
   constant/schema version, then the docs; the version is never a doc-only edit.
9. Extend the existing control before adding a parallel surface. If a request
   names an existing field, list, panel, or route, merge into it; a new
   component/overlay/window for the same concept needs an explicit question
   first.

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

`archive/` holds retired plans kept for historical context only: execution
records whose sequencing is closed, and designs superseded by a live document.
They are never authoritative and stop being edited. Live content is absorbed
into `readme.md`, `systems.md`, or `history.md`; anything not absorbed stays in
git history.

Current archive: [foundation-consolidation](archive/foundation-consolidation.md)
(Phases 18-21), [priority-audit](archive/priority-audit.md) (2026-11-17 audit),
[wave-1](archive/wave-1.md) (Wave 1 execution), and
[scroll-context-profiles](archive/scroll-context-profiles.md) (allocator
superseded by `plans/scroll-budget.md`).
