# Deliberate drops (legacy not carried forward)

Pre-1.0 fresh rebuild: old data is not an upgrade source. Everything below is removed unless a future plan explicitly reintroduces it.

## Server, API, hosting

- Legacy multi-UI control plane: mandatory `/` -> `/<ui-id>/` redirects, `ui-default` flag naming, theme-id grammar/reserved-segment coupling, `/uis`, `ui.json`, `/ui-version`, `?ui=` switching (generic theme folders remain: default at `/`, others at `/<theme>/`).
- Legacy `ui_state` shapes, v21/v23 relabel migrations, legacy `user.config.ui`/`layout`, legacy browser prefs migration.
- Chat-wide window-sync stream (`/chats/{id}/sync/events`, `/sync/check`, epoch/seq ring, `current_turn_*`/`slot_*` display vocabulary, client slot mirror); `?stream=1`; the job-debug stream as display authority; in-memory-only text request-id dedupe.
- Forced Playwright parity/baseline/expected-fail suites, back-to-back E2E gates, coverage floors, turn-flow id checkers.

## Chat and generation

- Persisted partial/stop markers and generation state; same-row regenerate path; legacy `origin: continue` rows; dual event writers and rings; inline party mode with a user row.
- Optimistic canonical rows; two-scroller history; the old local-only multi-queue send model (replaced by draft + Stop & Send).
- Image row full-record rewrites from finish/cancel/error; legacy re-anchor/placement behaviors outside the implemented D-110 row ops.

## Prompting and lore

- Legacy 48000 context fallback and implicit unlimited handling; legacy compression aliases/config migrations; two assembly paths; transient blocks ahead of volatile history (moved to the volatile tail); inert vector/score config; unused placement enum; flat matcher fallback; rebuild/append corpus mismatch; fake transport-boundary regex ownership.
- Loose prompt anchor/preset tables (user-placed insertion anchors): fixed contributors + scoped blocks + connection/profile model settings replace them; author notes use starred transient ignore-budget lorebook entries (chat quick-note view), not a separate block.
- Legacy delimiter formatting (`formatting.json` / `instruct_grouping`); per-rule profile regex HTTP CRUD (rule editing is client-side over the whole-set PUT).

## Data, config, auth

- Runtime legacy migrations and folder-era storage fallbacks (universe dirs/JSON fallbacks, legacy image arrays, old asset dirs); dead tables; second SQLite handle outside storage; marker keys (`defaults_imported`, ...) and the second preset-seed path; lenient single-file defaults loader and legacy snapshot conversions; legacy session schema/wrappers; login-only throttling; access-only grace replay; profile-owned server compression fields; blocking Python resolution at boot; duplicate health/status caches.
- Card/scenario legacy fields removed by the rebuild: scenario scope/filter, card `party_example`, character `SheetData.Config`, connection `cache_hints`.
- Unimplemented `bridge` endpoint mode; opaque params merging; automatic OpenAI fallback on unknown write protocols; model metadata with multiple owners.
- Shared-folder write/import/export endpoints (shared drop folders stay read-only exchange); admin backup download endpoint (backups restore via staged server-side restore, no client download).

## Tooling and packaging

- Legacy React/Lit UI scans in docsgen; `templates/` naming; hand-maintained request-shape docs; component doc scans; test-count/link checks that freeze doc prose.

## UI implementations dropped

- Mantine/React and Lit UI implementations (functional intent carried into `ui/default/docs/functional-spec.md`); floating in-app windows, geometry/z-order, surface registry of window kinds; expected-fail annotations and visual baselines; zustand per-row localStorage mirror with BroadcastChannel-only sync; legacy multi-UI control plane; job queue model that fights the server job state; theme designer/custom CSS; WebRTC/Web Locks/lease election for sync; visual-baseline parity parities.
- Browser compression worker (profile browser knobs and client lease/compressed-write routes; server-side companion/heuristic compression is the only path); PWA/mobile shell packaging (no manifest or service worker); shared label-help copy system (inline help + vendor tooltips + tour/shortcut help replace it); live debug activity terminal (diagnostics surface + per-job streams; events are mutation notifications, not a view log).

## Kept (for clarity)

- Turn/turn-overlay semantics, canonical commit, memory-only candidates, main slot model, guarded mutations, 409 busy semantics, idempotent retry, retry-before-first-delta, prompt contributor order/budgets/cache identity, lore trigger method semantics, provider protocol quirks, auth/session rotation semantics, config scope chain, seed provenance, storage tiers/locking, bundle formats, guided template/schema validation, media paths, companion protocol.
