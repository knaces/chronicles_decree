# AGENTS.md — Chronicles Decree
**Chronicles Decree** (*ScrollCache Engine*) is a long-form narrative scenario chat system built as a Go backend serving a Lit WebUI over SQLite (supporting single- and multi-user modes). Its core primitive is a scope-agnostic `universe` card acting as a composable instruction anchor with selectable `scenario` overlays (each containing its own `greetings` array) and optional lorebooks and character cast—scaling from macro world-simulations down to micro single-NPC or single-event setups.

This file contains build commands, environment conventions, verification rules, and documentation pointers only.

## Key Documentation
- **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md):** Authoritative system architecture, invariants, and subsystem specs. **Always read when planning or before modifying code.**
- **[readme.md](readme.md):** User-facing conceptual overview (may lag behind implementation). Do not change unless there are conceptual changes or important user facing instructions/notes.

## Project Conventions
- **Pre-Release Breaking Changes:** The project is unreleased; breaking schema/API changes are permitted. Replace, migrate, or delete legacy shapes in the same change—do not leave dead compatibility shims unless explicitly required.
- **PowerShell & Windows Environment:**
  - Prefer the `edit` tool over `.Replace()` or PowerShell here-strings (CRLF line endings break string matching).
  - Run `npm` via `cmd /c npm <command>` or `& "C:\Program Files\nodejs\npm.cmd" <command>` (PowerShell execution policy blocks `npm.ps1`).
  - Go is installed at `C:\Program Files\Go\bin` and is missing from non-interactive PATHs; prepend it when running shell commands:
    `$env:Path = "C:\Program Files\Go\bin;" + $env:Path`
- **Binary Root Resolution:** `DefaultRoot()` resolves relative to the executable, so `go run ./src` cannot locate `defaults/`. Either pass explicit flags:
  `go run ./src -universe-root <repo>/defaults/universe -character-root <repo>/defaults/character -defaults <repo>/defaults`
  or run the packaged binary from `builds/<target>/`.

## Verification & E2E (hard rules)
- **Climb the ladder; never start at E2E:** static types/vet -> unit/component/API tests -> targeted browser spec -> full E2E. E2E is the slowest, noisiest oracle; use it only for end-to-end wiring, minimal smoke, or explicitly required parity/cutover/visual/perf/a11y gates.
- **Use the right tool:** `tsc`/`go vet`/linters for contracts and missing fields; Vitest/`go test` for logic, state reducers, parsers, and edge cases; HTTP/API integration tests for Go endpoints, DB queries, and payload schemas; Testing Library/DOM tests for component state, clicks, and conditional rendering; E2E only for the minimal happy-path smoke suite (3-5 tests, CI) plus repo-named parity/cutover specs.
- **No E2E as a feedback loop:** the orchestrator/main session MUST NOT run full E2E, baseline updates, or large test logs. Delegate verification to a subagent/CI and require a <=20-line receipt (exit codes, counts, failing `file:line`, first error line, changed files). Redirect raw logs to `%TEMP%` and print only summaries; never paste server logs, HTML reports, or `error-context.md` into context.
- **Smallest failing scope first:** debug one spec file or `--grep` test; rerun full E2E once at slice exit, not after every edit. Keep slices small enough for one verifier pass.
- **Harness correctness before product diagnosis:** worker pools MUST key ports/data dirs by stable slot (`workerInfo.parallelIndex`, never raw `workerIndex`, which changes on worker restart) so one failure cannot cascade into fixture setup failures; `webServer.stdout` stays ignored unless `E2E_SERVER_LOG=1`; local reporter stays concise. Treat fixture/seed/cascade failures as harness defects, not product defects.
- **Expected-fail discipline:** `test.fail(true, "DEFECT: ...")` only for recorded defects; keep contract assertions unchanged; un-annotate only when the owning spec passes; never hide a real assertion failure behind a green run.
- **Commands:** E2E lives under `webui/e2e/`; run from `webui/`: `cmd /c npm run e2e -- <spec files or --grep>`; use `E2E_FIXTURE=base|states|bulk|cutover` when fixture-gated; `--update-snapshots` only in a dedicated reviewed run on the pinned image when required.

## Server Commands (run from `server/`)
- **Build & Verify:** `go build ./...`, `go vet ./...`
- **Test:** `go test ./...` or `go test -race ./...` (use `-run TestName -v` for targeted runs).
- **Coverage:** Run with an absolute path on `./src/...`, then verify floors:
  ```powershell
  go test ./src/... -coverprofile=C:\abs\path\to\cov.txt
  go run ./cmd/covercheck -profile C:\abs\path\to\cov.txt   # add -list to print all floors
  ```

## Versioning
- The build is pre-1.0 while the system is undeployed: `main.buildVersion` is stamped from `git describe --tags --always --dirty` (or `--version`), and the packaged `VERSION`/`-version` must match the tag.
- Schema tiers (system/profile/chat) version independently and use append-only migrations. Bundle formats carry their own `format`/`version`; entity `created_by`/`version` is content revision, not the app version.
- Compatibility starts at 1.0: pre-1.0 dev schemas may be rebuilt, but the version still bumps so stale data fails loudly. At 1.0, migrations, previous-format imports, and operator backup/restore are release gates. HTTP routes stay unversioned until an external API client exists.
- Policy and the bump checklist: version policy in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (P2).
