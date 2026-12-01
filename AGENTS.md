# AGENTS.md — Chronicles Decree
**Chronicles Decree** (*ScrollCache Engine*) is a long-form narrative scenario chat system built as a Go backend serving a Lit WebUI over SQLite (supporting single- and multi-user modes). Its core primitive is a scope-agnostic `universe` card acting as a composable instruction anchor with selectable `scenario` overlays (each containing its own `greetings` array) and optional lorebooks and character cast—scaling from macro world-simulations down to micro single-NPC or single-event setups.

This file contains build commands, environment conventions, and documentation pointers only.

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
