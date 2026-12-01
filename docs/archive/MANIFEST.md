# Archive manifest

Frozen migration record for the 2026-11 documentation rebuild (P1). One row per
moved or deleted file: where it came from, where it lives now, and the present
page that will own whatever survives the ledger pass.

**Read policy:** nothing here is current behavior. The archive is evidence for a
deliberate historical question, never an answer about the running code.

**Ledger:** claimed invariants from these files were tracked in the temporary
`docs/legacy/verification.md` and reached a present page only after a code pass.
Every row is now verified or dropped, and the ledger was deleted at P6.

## Snapshot roots

| Root | Holds |
|---|---|
| `legacy-2026-11/narratives/` | Flat per-topic narratives (the pre-tier generation) |
| `legacy-2026-11/extractions/` | Subsystem prose extracted out of `AGENTS.md` |
| `plans/` | Landed/superseded plan records, including the 2026-11-25 records |
| `audits/`, `logs/`, `notes/` | Evidence snapshots; `notes/` also holds the frozen P5 issue/spec note |

## P2 relocations (2026-11-30)

| Old path | New path | Reason |
|---|---|---|
| `ARCHITECTURE.md` | `docs/ARCHITECTURE.md` | overall present scope moved under `docs/` |
| `docs/temporary-code.md` | `legacy-2026-11/narratives/temporary-code.md` | policy moved to `docs/ARCHITECTURE.md`; registry stays generated |

## P4 relocations (2026-11-30)

| Old path | New path | Reason |
|---|---|---|
| `docs/ui-components.md` | `legacy-2026-11/narratives/ui-components.md` | catalog regenerated as `docs/generated/ui-components.md` |

## P5 relocations (2026-11-30)

| Old path | New path | Reason |
|---|---|---|
| `docs/plans/stabilize-new-core.md` | `plans/stabilize-new-core.md` | landed; O5 decision archives it |
| `docs/plans/11-30-26_issue.md` | `notes/2026-11-30-chat-sync-spec.md` | raw issue/spec note; open work carried into `docs/plans/guided-generation.md`, `chat-generation.md`, and `chat-sync-refactor.md` |

## P6 relocation (2026-12-01)

| Old path | New path | Reason |
|---|---|---|
| `docs/plans/documentation-rebuild.md` | `plans/documentation-rebuild.md` | plan closed after enforcement and ledger close-out |
| `docs/legacy/verification.md` | deleted | all 150 rows verified or dropped; no permanent legacy tier |

Archive layout: `README.md` owns the read/write policy and archive index;
`MANIFEST.md` owns the retired-path map. The split keeps the policy short while
the manifest stays the complete historical lookup.

## Narratives -> `legacy-2026-11/narratives/`

| Old path | Archive path | Target page |
|---|---|---|
| `docs/systems.md` | `narratives/systems.md` | every subsystem page (ledger harvest) |
| `docs/scrollcache.md` | `narratives/scrollcache.md` | `prompting.md` + `prompting-scroll.md` |
| `docs/database.md` | `narratives/database.md` | `data.md` |
| `docs/auth.md` | `narratives/auth.md` | `security.md` |
| `docs/routing.md` | `narratives/routing.md` | `http.md` |
| `docs/agent-reference.md` | `narratives/agent-reference.md` | commands -> root `AGENTS.md`; change guide -> dir `AGENTS.md` |
| `docs/theming.md` | `narratives/theming.md` | `ui-styling.md` |
| `docs/testing.md` | `narratives/testing.md` | commands -> root `AGENTS.md`; floors -> `server/cmd/covercheck`; facts -> `docs/generated/tests.md` |
| `docs/versioning.md` | `narratives/versioning.md` | `docs/ARCHITECTURE.md` policy + `data.md` + `libraries-sharing.md` |
| `docs/sharing.md` | `narratives/sharing.md` | `libraries-sharing.md` |
| `docs/deploy.md` | `narratives/deploy.md` | `scripts/build.ps1` / `build.sh`; layout -> `docs/ARCHITECTURE.md` |
| `docs/performance.md` | `narratives/performance.md` | `chat.md` pull windows + `prompting-scroll.md` |
| `docs/scratchpad.md` | `narratives/scratchpad.md` | root `AGENTS.md` (verification notes); durables -> plan/changelog |

## Extractions -> `legacy-2026-11/extractions/`

| Old path | Archive path | Target page |
|---|---|---|
| `docs/legacy/subsystems/chat.md` | `extractions/chat.md` | `chat.md`, `chat-reply.md`, `chat-drafts.md` |
| `docs/legacy/subsystems/data.md` | `extractions/data.md` | `data.md`, `data-migrations.md` |
| `docs/legacy/subsystems/generation.md` | `extractions/generation.md` | `generation.md`, `generation-images.md` |
| `docs/legacy/subsystems/http.md` | `extractions/http.md` | `http.md` |
| `docs/legacy/subsystems/libraries.md` | `extractions/libraries.md` | `libraries.md`, `libraries-sharing.md` |
| `docs/legacy/subsystems/prompting.md` | `extractions/prompting.md` | `prompting.md`, `prompting-scroll.md`, `prompting-lore.md` |
| `docs/legacy/subsystems/providers.md` | `extractions/providers.md` | `providers.md`, `providers-connections.md` |
| `docs/legacy/subsystems/security.md` | `extractions/security.md` | `security.md` |

## Deleted stubs

No content moved; git history keeps the redirect bodies.

| Deleted path | Target page |
|---|---|
| `docs/subsystems/README.md` | `docs/ARCHITECTURE.md` subsystem table |
| `docs/subsystems/chat.md` | `chat.md` |
| `docs/subsystems/data.md` | `data.md` |
| `docs/subsystems/generation.md` | `generation.md` |
| `docs/subsystems/http.md` | `http.md` |
| `docs/subsystems/libraries.md` | `libraries.md` |
| `docs/subsystems/prompting.md` | `prompting.md` |
| `docs/subsystems/providers.md` | `providers.md` |
| `docs/subsystems/security.md` | `security.md` |

## Plans -> `plans/`

| Old path | Target page |
|---|---|
| `docs/plans/context-screen.md` | `ui.md` (context bar) |
| `docs/plans/correctness-hardening.md` | dir `AGENTS.md` tripwires + `PLAN.md` `D-153` |
| `docs/plans/data-structure.md` | `configuration.md` (defines vs configs) |
| `docs/plans/debugging-improvements.md` | `generation.md` (job visibility) |
| `docs/plans/entity-images.md` | `libraries.md` (entity media) |
| `docs/plans/entity-imagine-async.md` | `generation.md` (image jobs) |
| `docs/plans/foundation-hardening.md` | `PLAN.md` deferred rows |
| `docs/plans/foundation-replan.md` | `PLAN.md` deferred rows |
| `docs/plans/guided-scenario.md` | `guided.md` |
| `docs/plans/guided-scopes.md` | `guided.md` |
| `docs/plans/guided-stepper.md` | `guided.md` |
| `docs/plans/history-search.md` | `chat.md` (search) |
| `docs/plans/identity-and-sharing.md` | `libraries.md`, `libraries-sharing.md` |
| `docs/plans/instruct-grouping.md` | `prompting.md` (static block order) |
| `docs/plans/llm-instruction-parse.md` | `prompting.md` (actions) |
| `docs/plans/macros.md` | `prompting.md` (macros) |
| `docs/plans/party-generation.md` | `prompting.md` (payload contract) |
| `docs/plans/profile-definitions.md` | `configuration.md` (profile ownership) |
| `docs/plans/promptbook-post-instructions.md` | `libraries.md` (promptbook) |
| `docs/plans/quick-replies.md` | `libraries.md` (quick replies) |
| `docs/plans/refactors.md` | dir `AGENTS.md`; `ui-styling.md` (tokens) |
| `docs/plans/roadmap.md` | `PLAN.md` |
| `docs/plans/scoped-configuration.md` | `configuration.md`, `configuration-owners.md` |
| `docs/plans/scroll-budget.md` | `prompting-scroll.md` |
| `docs/plans/scrollcache-identity.md` | `prompting-scroll.md` |
| `docs/plans/server-seams.md` | `PLAN.md` `D-153` |
| `docs/plans/stream-actions-and-db.md` | `prompting.md` (regex/actions) |
| `docs/plans/stream-fault-handling.md` | `generation.md` (failure modes) |
| `docs/plans/ui-picker.md` | `ui.md` (picker family) |
| `docs/plans/ui-system.md` | `ui.md`, `ui-styling.md` |
| `docs/plans/config-ownership.md` | `configuration-owners.md` |
| `docs/plans/documentation-refactor.md` | `docs/plans/documentation-rebuild.md` (superseded) |

Every moved plan carries an archive banner; P1 moves are dated 2026-11-27 and
the P6 plan move is dated 2026-12-01. Its body is unchanged history, so a stale
`Remaining` list inside it is not pending work.

## Still open at P1 close

`docs/plans/` keeps `PLAN.md`, `documentation-rebuild.md`,
`image-history-editing.md`, `tts.md`, and `stabilize-new-core.md` (pending the
O5 decision). `docs/ui-components.md` and `docs/temporary-code.md` stay at the
root until P2/P4 decouple `server/cmd/docsgen`.
