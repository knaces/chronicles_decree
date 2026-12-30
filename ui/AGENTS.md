# UI projects container

`ui/` holds independent UI projects (one subfolder per project/theme; `ui/nuxtui/` is primary; each is served at `/<folder>/`). Each project owns its dependencies, build/test scripts, docs, and `AGENTS.md`; projects share only the server API contract. Served as static theme folders by the server's generic static host; no project knows the server's internals.

## Shared rules
- **Keep files concise:** enforce density; expand only for genuine ambiguities; reference paths instead of restating discoverable facts. Reserve deep design for high-invariant systems (chat/turn flow, streaming, prompt budgets, sync, config, client auth); standard CRUD points to the standard contract.
- **Project docs:** behavior contracts and architecture live under `ui/<project>/docs/` (e.g. `functional-spec.md`, `information-architecture.md`, `surface-composition.md`, `design-system.md`, `blueprint.md`); shared documentation standards in [../docs/AGENTS.md](../docs/AGENTS.md).

## UI verification policy
Start at the lowest-cost signal that proves the change and stop once verified. Browser automation is high-latency, noisy, token-expensive: use it only as a last resort with strict caps.
- **Circuit breakers:** no browser debugging loops (max 1 automated browser run per task; if it fails, log and diagnose via Vitest/unit tests or manual inspection, never retry or dump DOM); no ad-hoc Playwright scripts or verbose snapshots; redirect test output to temp files and extract only exit codes, counts, and first failing file:line.
- **Ladder:** (1) static `tsc --noEmit`/linters; (2) scoped Vitest + stream contract tests for SSE/chunk framing/IDs/resume/terminals; (3) visual/minimal existing happy-path smoke for layout or end-to-end wiring (no per-feature suites, visual baselines, expected-fail registries, or parity runs); (4) full suites only at slice exits and CI, never in the inner edit loop.
- **Test value & harness:** keep high-signal contract tests (turn settlement/stop/debounce, prompt budgets, lore triggers, stream replay, guided validation, client config scope); assert public store actions/rendered roles, never CSS classes/internal state/trivial getters; prune tests for removed behavior; deterministic and isolated (no wall-clock sleeps; fake timers/injected clocks); record quarantined tests/flakes in the owning plan, never mask failures.
