# Verification Policy
Start at the lowest-cost signal that proves the change and stop immediately once verified. End-to-end and browser automation suites are high-latency, noisy, and token-expensive--treat them as a last resort with strict execution caps. Prefer fast static checks, unit/integration tests, or manual inspection over automated end-to-end loops.

## Circuit Breakers (Strict Limits)
- No End-to-End Debugging Loops: Never iterate on failing end-to-end or browser tests inside the inner edit loop. Maximum 1 automated end-to-end run per task; if it fails, stop, log the failure, and diagnose via unit/API tests or manual inspection instead of reading raw dumps or retrying.
- No Ad-Hoc Automation Scripts: Never generate temporary end-to-end scripts or dump verbose DOM trees, snapshots, or traces to verify changes.
- Output Truncation: Redirect all test output to temp files (/tmp/...). Never dump raw traces, snapshots, or full test logs into context--extract only exit codes, pass/fail counts, and the first failing file:line.

## Ladder
1. Static Analysis: Build, typecheck, and lint commands. Proves syntax, types, and interfaces.
2. Scoped Tests: Unit, package, or API/contract tests targeting only the changed behavior and state transitions.
3. Minimal End-to-End / Smoke: Reserved strictly for real cross-system wiring via a small happy-path smoke suite or manual visual inspection. The one check beside it is `ui/nuxtui/tests/layout.spec.ts`, which goes through all screens and looks for text and controls that are cut off or out of reach; it compares no pictures and needs no edit for a new page, panel or surface. Forbidden: per-feature end-to-end suites, visual baselines, expected-fail registries, and back-to-back parity runs.
- Real-server UI smoke gate: `cd ui/nuxtui; npm run smoke:real` builds the Go server + primary UI (`/`) and runs `tests/real-smoke.spec.ts` against it with a local scripted stub provider; separate from `npm run verify`; GitHub runs it on every push (job `real-server`); max 1 recorded run per gate, failures diagnosed from server logs and Go/Vitest/unit tests, never retried in a loop.
4. Full Suites: Run only at milestone/slice exits and in CI--never in the inner edit loop.

## Test Value Rules
- Keep High-Signal Contracts: Preserve tests encoding non-obvious invariants, edge cases, concurrency/locking, replay/resume logic, validation rules, and state machines.
- Test Behavior, Not Internals: Assert intent through public interfaces and contracts. Never write or port tests coupled to private internals, storage schemas, legacy paths, or trivial getters.
- Prune Dead Tests: Delete tests covering removed behavior alongside that behavior.

## Harness Rules
- Deterministic & Isolated: Enforce per-test isolation. Never use wall-clock sleep calls--inject clocks, fake timers, or TTL seams instead.
- Contract Assertions: Assert structured outputs, framing, and terminal states rather than brittle raw text logs.
- Explicit Debt: Record quarantined tests or known flakes in the owning plan (docs/plans/<topic>.md); never mask failures behind a green summary.
