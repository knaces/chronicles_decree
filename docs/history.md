# History

Phase-level log of milestones and decisions. Add an entry at the end of each
phase; do not log every commit here.

## 2026-11-14 — Phase 3: docs, tests, tooling

**Scope**
- Documentation set with curated/generated/archive separation.
- `server/cmd/docsgen` and `scripts/docs` wrappers.
- `scripts/check` local gate and CI docs check.
- happy-dom component tests, state-controller tests, docsgen tests.
- Committed `scripts/e2e` browser smoke harness.

**Decisions**
- Generated facts live under `docs/generated/`; curated docs link to them.
- The retired architectural text moved to `docs/archive/architectural-spec.txt`.
- `history`, `deferred`, `temporary-code`, and `scratchpad` are separate docs so
  each can be pruned on its own cadence.
- E2E remains optional/local and is not required in CI yet.

## 2026-11-14 — Phase 2: structure

**Scope**
- Split `app-shell` into reply runtime, health monitor, navigation, compressor
  runtime, chat workspace, and overlay composition.
- Split the universe library into list shell, card editor, and lorebook tab.
- Windowed chat history and virtualized lorebook lists.
- Split server job/image files and HTTP tests by concern.

**Decisions**
- Chat history uses a newest-120 window with “load older” and scroll anchoring;
  variable-height full virtualization is deferred.
- Live and reattached reply streams share one handler factory.
- Server splits stay inside their packages; no public API change.

**Verification**
- Go tests/lint, webui tests/build, CDP smoke for universe save, 150-turn
  windowing, and a live reply through a mock provider.

## 2026-11-14 — Phase 1: foundation cleanup

**Scope**
- Versioned `schema_version` migrations; v1 is the clean baseline.
- HTTP middleware: panic recovery, request IDs, structured logging.
- Strict JSON content type/trailing-data handling and dependency validation.
- Context cancellation/deadline error mapping.
- Universe delete/reload verification and dead-code cleanup.
- Typed lorebook book responses with custom JSON.
- Shared lorebook entry editor; build scripts; CI race/lint pinning; docs
  alignment.

**Decisions**
- Incompatible dev schemas are rebuilt rather than preserved; the app is not
  deployed.
- `lorebookmgr.Book` keeps the union JSON shape behind typed accessors.
- The shared lorebook editor is the single entry form for chat and universe
  screens.

## Earlier — Skeleton

Initial Go/Frontend skeleton: storage tiers, API/connection model, secrets,
promptbook, characters, universes, lorebooks, scroll/reply pipeline, swipe
system, jobs/pools, images, and the Lit UI shell.
