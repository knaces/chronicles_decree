# Verification policy

Start at the cheapest signal that can prove the change; stop once the claim is proven.

## Ladder

1. **Static:** `go build ./...`, `go vet ./...`, `tsc --noEmit`, lints. Proves interfaces and types.
2. **Scoped tests:** package or HTTP API tests for changed behavior; Vitest for UI stores/logic; stream contract tests for framing, ids, resume, and terminal states.
3. **Minimal browser smoke:** only for real end-to-end wiring; a small happy-path suite (send/stream/stop, settings save, popout load). No per-feature browser suites, no visual baselines, no expected-fail registries, no back-to-back parity runs.
4. **Full suites:** run at slice exits and in CI, never as the edit loop. Logs go to temp files; receipts report exit codes, counts, and first failing file:line only.

## Test value rule

- Keep tests that encode non-obvious contracts: turn settlement/stop/debounce, prompt scroll budgets, lore triggers, provider protocol quirks, auth sessions/rotation, SQLite locking and migrations, job stream replay/resume, guided validation, config scope resolution.
- Do not port tests that assert internals, table names, legacy paths, or trivial getters. Tests state intent through manager/HTTP contracts, not implementation structure.
- A test that only covers deleted behavior is deleted with that behavior.

## Harness rules

- Deterministic and isolated per test; no wall-clock sleeps (inject clocks and TTL seams).
- Stream tests assert event framing and terminal state, not raw text logs.
- Verification debt (quarantined tests, known flakes) is recorded in the owning plan, never masked by a green summary.
