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
| [systems.md](systems.md) | Conceptual subsystems, request/reply flows, prompt order |
| [../companion/README.md](../companion/README.md) | Python LLMLingua-2 compression companion: install, models, loopback protocol |
| [database.md](database.md) | SQLite tiers, lifecycle, migrations, table ownership |
| [routing.md](routing.md) | HTTP/SSE/static routing and frontend URL/window routing |
| [performance.md](performance.md) | Pull windows, virtual scroller, benchmarks |
| [testing.md](testing.md) | Test layers, commands, coverage, E2E harness |
| [history.md](history.md) | Phase milestones and key decisions |
| [deferred.md](deferred.md) | Deferred work with stable IDs and triggers |
| [temporary-code.md](temporary-code.md) | TODOs, stubs, shims, and removal criteria |
| [scratchpad.md](scratchpad.md) | Ephemeral working notes; never authoritative |

## Plans

**Active plan:** [plans/foundation-replan.md](plans/foundation-replan.md) —
lifecycle integrity → identity/override rules → one screen/handler mechanism →
compartmentalization → shipped gaps → optional features.
[plans/foundation-hardening.md](plans/foundation-hardening.md) is the landed
execution record; [plans/roadmap.md](plans/roadmap.md) remains the inventory
reference. The audits below are design references and historical records.

Every plan opens with a status line: `active`, `landed`, `implemented`,
`partially landed`, `deferred`, or `historical`/`superseded`. A plan whose work
is fully absorbed keeps its status line and stops being edited; retired text
that no longer matches the code is deleted (git history retains it).

| Plan | Scope |
|---|---|
| [plans/foundation-replan.md](plans/foundation-replan.md) | Active (2026-11-21). Lifecycle integrity (login limiter, job registries), identity/override rules, one screen/handler mechanism (override forms, route helpers, error text, defaults cache), compartmentalization, shipped gaps, then optional features. Supersedes the sequencing of `foundation-hardening.md`. |
| [plans/foundation-hardening.md](plans/foundation-hardening.md) | Landed (2026-11-19 → 2026-11-21). Execution record: doc/status reconciliation, verified crud removal, gallery atomicity, one prepared-prompt path, bundle integrity, copy/route helpers, reaction builder, combobox core, server/UI compartmentalization, shipped-gap UX, deferred-feature first slices. |
| [plans/roadmap.md](plans/roadmap.md) | Inventory reference. Four tracks (`FEAT` implement, `QUAL` improve, `GEN` generalize, `CMP` compartmentalize), baseline, and the deferred map. Its wave sequencing is superseded by `foundation-replan.md`. |
| [plans/data-structure.md](plans/data-structure.md) | Shipped defaults split into `defines/` (prompt text) and `configs/` (runtime settings), plus strict validation, provenance, and the `<data>/defaults/configs` deployment override. Phases 0-3 landed; Phase 4 (legacy single-file loader removal) is partial. |
| [plans/profile-definitions.md](plans/profile-definitions.md) | Resolved 2026-11-22: profile prompt snapshot, starter/reload picker, profile v13 universe cards with folder migration, profile v14 media index with batched galleries, reset keeping connections/secrets by default, and configurable SQLite synchronous mode. |
| [plans/refactors.md](plans/refactors.md) | Remaining refactor track: R1 command bus + shortcuts (D-026) and R2 component directories (D-012) landed 2026-11-22; R3 design tokens in progress (settings and chat families landed, library/ui next); R4 listener consistency remains. |
| [plans/history-search.md](plans/history-search.md) | Deferred FTS5 full-history search: per-chat indexes, ranked snippets, filters, cross-chat fan-out, and jump-to-turn UI (D-108). |
| [plans/wave-1.md](plans/wave-1.md) | Historical: Wave 1 execution record (`QUAL-02` filter multiselect, `GEN-04` request-body alias removal, `GEN-01`/`GEN-03` image pipeline stages); landed 2026-11-18. |
| [plans/priority-audit.md](plans/priority-audit.md) | Historical audit (2026-11-17): verified data-integrity gaps, duplication, dead surface, and the merged priority list through rank 53. Phases 22–25 and ranks 28–41 landed. |
| [plans/foundation-consolidation.md](plans/foundation-consolidation.md) | Historical (Phases 18–21): shared primitives, provider registries, prompt-pipeline unification, manager compartmentalization. Absorbed into `priority-audit.md` as `P-*` items. |
| [plans/identity-and-sharing.md](plans/identity-and-sharing.md) | Creation-time date-code prefixes on universe/character names and the zstd group-folder import/export contract. |
| [plans/instruct-grouping.md](plans/instruct-grouping.md) | User-level paired delimiters around the four core prompt groups (system instructions, scenario, baked references, transient references). |
| [plans/context-screen.md](plans/context-screen.md) | Context promoted to the chat bar with settings/static/volatile tabs, per-chat window/RB budget, chat-level compression, and the trigger-evaluation caching investigation. |
| [plans/entity-images.md](plans/entity-images.md) | Universe/character image galleries (tagged expressions/states, upload/serve/bundles) and later generated portraits/covers. |
| [plans/quick-replies.md](plans/quick-replies.md) | Profile-level quick-reply snippets for the prompt bar, slash shortcuts, and send/insert behavior. |
| [plans/macros.md](plans/macros.md) | Prompt macro semantics: `{{user}}`, context-aware `{{party}}`, new `{{allparty}}` and `{{allnotuser}}`. |
| [plans/llm-instruction-parse.md](plans/llm-instruction-parse.md) | Generic instruction → structured reply → parse → dispatch framework for expressions, trackers, dice, and guided generation; future Risor scripting seam. |
| [plans/party-generation.md](plans/party-generation.md) | Authoritative party vs universe generation design: connection-identity specialization, piggyback/specialized payload order, universe user/grouped/individual modes, wrappers/pacing/post/final rules, entity personality/example, profile universe overrides. |
| [plans/scrollcache-identity.md](plans/scrollcache-identity.md) | Per-chat+connection ScrollCache identity, TTL/death, prompt_cache_key/previous_response_id refresh, party_rows grouping, min/max windows, chat-close staleness, and the party-generation dedicated scroll. Window arithmetic superseded by `scroll-budget.md`. |
| [plans/scroll-budget.md](plans/scroll-budget.md) | Scroll budget redesign: hard requirements (INSTRUCT/CT/MRT/LB) then a context-scaled AT split (V/C/R/S), Simple/Traditional/Advanced modes, `min_window` removal, budget payload, and the segmented context bar. |
| [plans/scroll-context-profiles.md](plans/scroll-context-profiles.md) | Historical (superseded by `scroll-budget.md`): per-size context profiles and the MT/AW + VB/CB allocator. |
| [plans/debugging-improvements.md](plans/debugging-improvements.md) | Debugging plan for live testing: thinking/payload/party diffs, persisted payloads, cache observability, replay, diagnostic bundles, runtime correlation. |
| [plans/tts.md](plans/tts.md) | Text-to-speech pipeline: `tts` connections, provider registry + OpenAI-compatible adapter, chat-schema v7 clips (v6 is image variants), job priority, speak/playback UI, and settings. |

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

Retired material is removed once its live content is absorbed into `readme.md`
or a curated doc; git history keeps the old text. There is no `archive/`
folder at rest.
