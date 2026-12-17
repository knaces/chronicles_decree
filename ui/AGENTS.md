# UI Agent Rules

## Keep Files Concise
Enforce high information density and eliminate verbose prose to prevent context drift. Only expand on genuine ambiguities. Never rehash existing documentation or easily discoverable codebase facts—use file path references instead. Reserve detailed design specs for UI systems with strict invariants (e.g., chat/turn flow, streaming/SSE state, prompt scroll budgets, sync, config, client auth). Standard entity views/CRUD require only a component owner and a reference to the standard validation/CRUD contract; never re-specify boilerplate CRUD.

## UI Verification Policy
Start at the lowest-cost signal that proves the change and stop immediately once verified. Browser automation (e.g., Playwright) is high-latency, noisy, and token-expensive—treat it as a last resort with strict execution caps.

Circuit Breakers (Strict Limits)

• No Browser Debugging Loops: Never iterate on failing Playwright tests inside the edit loop. Maximum 1 automated browser run per task; if it fails, stop, log the failure, and diagnose via Vitest/unit tests or a visual browser instead of reading DOM dumps or retrying.
• No Ad-Hoc Browser Scripts: Never generate temporary Playwright scripts or dump verbose DOM/accessibility trees to verify layout or styling.
• Output Truncation: Redirect all test output to temp files (/tmp/...). Never dump raw browser traces, HTML snapshots, or full logs into context—extract only exit codes, pass/fail counts, and the first failing file:line.

## Ladder
1. Static: tsc --noEmit and frontend linters. Proves types, props, and interfaces.
2. Scoped Tests: Vitest for UI stores, hooks, reducers, and client logic; stream contract tests for SSE/chunk framing, IDs, resume, and terminal states.
3. Visual / Minimal Browser Smoke: For layout, CSS, or real end-to-end wiring, use a visual browser check or run only the existing minimal happy-path smoke suite (send/stream/stop, settings save, popout load). Forbidden: per-feature browser suites, visual baselines, expected-fail registries, and back-to-back parity runs.
4. Full Suites: Run only at slice exits and in CI—never in the inner edit loop.

## UI Test Value & Harness Rules
• Keep High-Signal Contracts: Preserve tests encoding non-obvious UI invariants (turn settlement/stop/debounce, prompt scroll budgets, lore triggers, stream replay/resume, guided form validation, client config scope resolution).
• Test Behavior, Not Internals: Assert user/store intent through public store actions or rendered roles—never test CSS class names, internal component state, or trivial getters.
• Prune Dead Tests: Delete tests covering removed UI behavior alongside that behavior.
• Deterministic & Isolated: Enforce per-test isolation. Never use wall-clock sleep or real setTimeout delays—use fake timers (vi.useFakeTimers()) and injected clocks.
• Explicit Debt: Record quarantined tests or known flakes in the owning plan (docs/plans/<topic>.md); never mask failures behind a green summary.
