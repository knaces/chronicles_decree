# AGENTS.md — Chronicles Decree
Chronicles Decree ("ScrollCache Engine") is a narrative scenario chat system designed for more effective and efficient long-form content—built as a Go backend serving a Lit WebUI over SQLite for single or multi-user use. Its primary entry point is a `universe` card acting as an instruction system with subdefined `scenario` objects (each with its own `greetings` array) and optional lore and character predefines, scaling from macro full universes down to micro single-NPC or single-event setups. Conceptual overview: [README.md](README.md) (may lag code); status, package map, and subsystem ownership: [ARCHITECTURE.md](ARCHITECTURE.md). This file keeps commands, conventions, and pointers only.

## Project conventions
- Unreleased; breaking changes are allowed. Replace, migrate, or delete an old shape in the same change.
- PowerShell: prefer the `edit` tool over `.Replace`/here-strings (CRLF breaks them), and run `npm` via `cmd /c npm <command>` or `& "C:\Program Files\nodejs\npm.cmd" <command>` (PowerShell blocks `npm.ps1`).
- `DefaultRoot()` is exe-relative, so `go run ./src` cannot find `defaults/`; pass `-universe-root <repo>/defaults/universe -character-root <repo>/defaults/character -defaults <repo>/defaults`, or run the built binary from `builds/<target>/`.

## Server commands (from `server/`)
- `go build ./...`, `go vet ./...`, `go test ./...`, `go test -race ./...` (`-run TestName -v` for one).
- Coverage: `go test ./src/... -coverprofile=C:\abs\cov.txt` (absolute path, `./src/...`), then `go run ./cmd/covercheck -profile cov.txt` (`-list` prints every floor).
- `golangci-lint run` — lint (config `server/.golangci.yml`; CI pins v2.15.0).
- Go lives at `C:\Program Files\Go\bin` but is not on the non-interactive PATH: `$env:Path = "C:\Program Files\Go\bin;" + $env:Path`.

## WebUI commands (from `webui/`)
- `npm install`, `npm test`, `npm run test:coverage`, `npm run lint:unused`, `npm run build` (`tsc --noEmit && vite build` -> `webui/default/`).

## Repo scripts (from the repo root)
- `scripts/check.ps1` / `check.sh` — local gate: gofmt, vet, tests + coverage floors, lint, docs check, WebUI tests/build.
- `scripts/build.ps1` / `build.sh` — package into `builds/<target>/` (`--target linux-amd64`, `--tar`, `--clean`); see [docs/deploy.md](docs/deploy.md).
- `scripts/docs.ps1` / `docs.sh` — regenerate `docs/generated`; add `-Check` / `--check` to verify.
- `scripts/backup.ps1` / `backup.sh` — VACUUM-INTO snapshots; `scripts/e2e/run.ps1` / `run.sh` — advisory CDP smoke (`-Reply` adds the reply case).

## Documentation map
Read the owning page before grepping.

| Need | Page |
|---|---|
| Package map, dependency direction, request lifecycle, prompt order | [ARCHITECTURE.md](ARCHITECTURE.md) |
| Storage, schema, migrations, backup | [docs/subsystems/data.md](docs/subsystems/data.md) |
| APIs, connections, providers, tokenizer, secrets | [docs/subsystems/providers.md](docs/subsystems/providers.md) |
| Chat sessions, turns, drafts, branch, search | [docs/subsystems/chat.md](docs/subsystems/chat.md) |
| Scroll, prompts, lore, macros, regex, compression | [docs/subsystems/prompting.md](docs/subsystems/prompting.md) |
| Jobs, pools, streaming, images, textgen | [docs/subsystems/generation.md](docs/subsystems/generation.md) |
| Universes, characters, lorebooks, promptbook, quick replies | [docs/subsystems/libraries.md](docs/subsystems/libraries.md) |
| HTTP routes, errors, middleware, SSE | [docs/subsystems/http.md](docs/subsystems/http.md) |
| Auth, sessions, spaces, admin | [docs/subsystems/security.md](docs/subsystems/security.md) |
| WebUI shell, state, components, theming | [docs/subsystems/ui.md](docs/subsystems/ui.md) |
| Configuration scopes, seeds, owner matrix | [docs/subsystems/configuration.md](docs/subsystems/configuration.md) |
| Documentation index, curated guides, legacy map | [docs/subsystems/README.md](docs/subsystems/README.md) |
| Active/deferred queue, stable `D-###` IDs | [docs/plans/PLAN.md](docs/plans/PLAN.md) |
| Routes, schema, defaults, tests, packages | [docs/generated/](docs/generated/) |

## Document authority
- Current behavior lives only in `ARCHITECTURE.md`, subsystem pages marked `current`, and `docs/generated/` (regenerate, never hand-edit). `readme.md` is conceptual; `unverified extraction` is a lead; bannered legacy pages and `docs/archive/` are history.
- Plans and audits are proposals and records, not specs. Only an `## Active` item in [docs/plans/PLAN.md](docs/plans/PLAN.md) authorizes work; `Deferred` and `Unverified / old` are leads that need re-checking, never a queue. Do not promote or start one without user approval.
- Before acting on a plan or audit note, read its status header and newest dated `Landed`/`Implemented` entry. That entry and the code outrank older tables, checklists, and "remaining" prose in the same file; fix the stale text in place when you touch it.
- Never carry old notes forward as current. Extract the invariant or decision into the owning current page and link archived evidence; do not copy history/checkpoint text into specs or rules.
- On conflict, resolve with the code first, then active `PLAN.md` state and the owning subsystem page, and record the correction instead of following the stale note.

## History and changelog
- No general history file. Checkpoints go to `docs/archive/logs/YYYY-MM-DD.md`; if an LLM reference history is ever needed, cap it at the last 20 entries and prune it at every checkpoint.
- `CHANGELOG.md` is release-level only, not an agent read target, and does not exist yet. See [docs/versioning.md](docs/versioning.md).

## Subsystem documentation
The docs refactor is staged: `docs/subsystems/` is the target owner, but coverage is still partial and some pages (or sections) remain `unverified extraction`. Legacy pages such as `systems.md` stay in place until their content is folded into the owning subsystem page. `docs/generated/` is never hand-edited; regenerate it with `scripts/docs.ps1` / `scripts/docs.sh`.
- When changing code, open the owning `docs/subsystems/` page if one exists and correct whatever your change—or your read of the code—proves stale: interfaces, data flow, paths, and ownership.
- Where a subsystem is only partly migrated, say what is current versus legacy instead of presenting an unfinished abstraction as complete; link the legacy page rather than duplicating it.
- Fix documentation in passing. Do not create new subsystem pages for untouched subsystems or start a broad rewrite unless asked.
- Keep plans, active gaps, and deferred work in `docs/plans/`, not in subsystem pages.
