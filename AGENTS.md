# AGENTS.md — Chronicles Decree

Chronicles Decree ("ScrollCache Engine"): a Go backend that HTTP-serves the Lit WebUI, with SQLite storage. Status, package map, and subsystem ownership: [ARCHITECTURE.md](ARCHITECTURE.md). This file keeps commands, conventions, and pointers only.

## Release status

Unreleased; breaking changes are allowed. Replace, migrate, or delete an old shape in the same change. Ask when the *design* is ambiguous, not when the work is large.

## Working rules

- **Preplan first.** Output the plan before any edit — intended behavior, existing seam, files/tests, open questions, verification, and a configuration-ownership audit. This applies even when the user says "build", "implement", "fix", or "go". "Planning only" means record, don't implement.
- **Reuse before adding.** Find the owner by concept (not just name), name the seam being extended, and generalize on the second consumer. A new abstraction needs two real consumers and a stated trigger. If you cannot name the existing mechanism, record the gap in `docs/deferred.md` before writing new code.
- **Configuration has one owner.** Trace `editing surface -> storage key -> resolver -> request body -> consumer`. Scopes: **application** (boot/deploy: flags/env, `app.*`, system config), **profile** (`user.config` + seeded profile rows), **local** (chat delta), **request** (transient). Inheritance is application -> profile -> profile domain (selected connection/card/scenario) -> local -> request. A missing local value inherits; `clear` returns to inherited; never invent a client or server default; UI guards use server-effective values. A fallback is allowed only when the owner value is absent and must be named.
- **No seed is read at request time** and no profile default is copied into the browser.
- **Tests prove both** inheritance (the owner value reaches the request) and absence (unset stays unset).
- **Ask before large ambiguous decisions**; use the `question` tool when the answer changes the implementation direction.
- `AGENTS.md`, `docs/history.md`, and plans are never the spec. Current behavior lives in `ARCHITECTURE.md` + `docs/subsystems/`; routes, schema, defaults, and tests live in `docs/generated/`.

## Server commands (from `server/`)

- `go build ./...`, `go vet ./...`, `go test ./...`, `go test -race ./...` (`-run TestName -v` for one).
- Coverage: `go test ./src/... -coverprofile=C:\abs\cov.txt` (absolute path, `./src/...`), then `go run ./cmd/covercheck -profile cov.txt` (`-list` prints every floor).
- `golangci-lint run` — lint (config `server/.golangci.yml`; CI pins v2.15.0).
- Go lives at `C:\Program Files\Go\bin` but is not on the non-interactive PATH: `$env:Path = "C:\Program Files\Go\bin;" + $env:Path`.

## WebUI commands (from `webui/`)

- `npm install`, `npm test`, `npm run test:coverage`, `npm run lint:unused`, `npm run build` (`tsc --noEmit && vite build` -> `webui/default/`).
- PowerShell blocks `npm.ps1`: use `cmd /c npm <command>` or `& "C:\Program Files\nodejs\npm.cmd" <command>`.

## Repo scripts (from the repo root)

- `scripts/check.ps1` / `check.sh` — local gate: gofmt, vet, tests + coverage floors, lint, docs check, WebUI tests/build.
- `scripts/build.ps1` / `build.sh` — package into `builds/<target>/` (`--target linux-amd64`, `--tar`, `--clean`); see [docs/deploy.md](docs/deploy.md).
- `scripts/docs.ps1` / `docs.sh` — regenerate `docs/generated`; add `-Check` / `--check` to verify.
- `scripts/backup.ps1` / `backup.sh` — VACUUM-INTO snapshots; `scripts/e2e/run.ps1` / `run.sh` — advisory CDP smoke (`-Reply` adds the reply case).

## Environment quirks

- `DefaultRoot()` is exe-relative, so `go run ./src` cannot find `defaults/`: pass `-universe-root <repo>/defaults/universe -character-root <repo>/defaults/character -defaults <repo>/defaults`, or run the built binary from `builds/<target>/`.
- Windows PowerShell: prefer the `edit` tool over `.Replace`/here-strings (CRLF breaks them); run `npm` through `cmd /c`.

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
| Routes, schema, defaults, tests, packages | [docs/generated/](docs/generated/) |

Rules: **replace, never append** (fix the owning page in place); **never read or search `docs/archive/`** unless the user explicitly asks for historical evidence; **do not hand-copy generated facts** (link them); `readme.md` is conceptual and may lag. A page still marked `unverified extraction` needs a code pass before you rely on it.

## Plans and records

Active and deferred work live in `.opencode/plans/PLAN.md` (`## Active` / `## Deferred`, `- [ ]` checkboxes). When a session ends, update the checkboxes and append a compact `[YYYY-MM-DD] [IMPLEMENTED|CANCELLED]` entry to `.opencode/plans/archive/YYYY-MM-DD.md`; never read archive files unless asked. Feature plans stay in `docs/plans/` while active and move to `docs/archive/plans/` once landed.
