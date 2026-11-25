# Agent Reference

> **Legacy (fold pending).** Working rules, commands, and environment quirks
> live in [../AGENTS.md](../AGENTS.md); architecture lives in
> [../ARCHITECTURE.md](../ARCHITECTURE.md). This page predates that split and
> duplicates parts of both; fold the remaining detail into `AGENTS.md` (D-154).

Start here when working in this repository. Current behavior is canonical in
[../ARCHITECTURE.md](../ARCHITECTURE.md) and
[subsystems/](subsystems/README.md); the subsystem index also maps the curated
guides, and `readme.md` at the repo root is the conceptual overview.
Operational detail lives in [systems.md](systems.md), [database.md](database.md),
and [routing.md](routing.md) until their material finishes migrating into
`subsystems/`.

## Release status

This software is **unreleased**. Breaking changes, schema migrations, prompt
reshapes, and large refactors are expected; do not preserve a legacy shape for
compatibility unless the user asks. Ask when the design is ambiguous, not
because the change is large.

## Environment

- Go is **not on PATH** in non-interactive Windows shells:
  `$env:Path = "C:\Program Files\Go\bin;" + $env:Path`
- PowerShell blocks `npm.ps1` (execution policy). Use
  `& "C:\Program Files\nodejs\npm.cmd" ...` or `cmd /c npm ...`.
- PowerShell scripts may need
  `powershell -ExecutionPolicy Bypass -File .\scripts\build.ps1`.
- `go test -race` needs CGO. It runs in CI on Linux; local Windows runs may not
  support it. Use `go test ./...` locally and let CI cover `-race`.
- `go run ./src` cannot find `defaults/` because the executable lives in the
  build cache. Pass `-universe-root <repo>/defaults/universe
  -character-root <repo>/defaults/character -defaults <repo>/defaults`, or run
  the built binary from `builds/`.
- `scripts/build.ps1` / `build.sh` resolve Go and Node paths and package
  `builds/{chronicles-server.exe,defaults,webui}`.

## Commands

From `server/`:

```bash
go build ./...
go vet ./...
go test ./...
go test ./src/api/ -run TestResolveConnection -v
go run ./cmd/covercheck -profile coverage.out   # coverage floors (-list for all)
golangci-lint run ./...
```

From `webui/`:

```bash
npm test
npm run lint:unused   # tsc --noUnusedLocals --noUnusedParameters
npm run build         # tsc --noEmit && vite build -> webui/default
```

Full local gate:

```bash
./scripts/check.sh
# or
powershell -ExecutionPolicy Bypass -File .\scripts\check.ps1
```

Documentation:

```bash
./scripts/docs.sh           # regenerate docs/generated
./scripts/docs.sh --check   # CI stale check
```

Backup/integrity:

```bash
cd server
go run ./cmd/dbtool -data ../data -check
go run ./cmd/dbtool -data ../data -out ../backups/latest
# or scripts/backup.sh / scripts/backup.ps1
```

Optional browser smoke harness:

```bash
./scripts/e2e/run.sh
# or
powershell -ExecutionPolicy Bypass -File .\scripts\e2e\run.ps1
```

## Repository map

| Path | Contents |
|---|---|
| `server/src/httpapi/` | HTTP/SSE routes, middleware, static hosting, shared decode/error helpers |
| `server/src/storage/` | Global system DB repo, profile/chat SQLite repos, schema, versioned migrations |
| `server/src/auth/` | Global accounts, password hashing, sessions, invitations, auth mode |
| `server/src/space/` | Per-profile manager stack (`users/<id>/profile.db` + chats) |
| `server/src/bootstrap/` | Fresh-start guard: debug-gated pre-auth reset and system DB open |
| `server/src/chat/` | Sessions, turns, transient groups/drafts, party engine, reply jobs/pools, images |
| `server/src/scroll/` | Context-window assembly and invalidation |
| `server/src/lorebooks/` | Pure lorebook trigger engine |
| `server/src/lorebookmgr/` | User/universe/chat book and entry CRUD |
| `server/src/promptbook/`, `user/`, `character/` | Shared instruction supplements, profile, global character sheets |
| `server/src/universe/` | Folder-backed universe cards, validation, copy/delete |
| `server/src/api/` | Provider/connection model, transport, tokenizer selection |
| `server/src/secrets/` | AES-GCM secret storage |
| `server/src/image/`, `tts/`, `compressor/` | Image providers, TTS placeholder, server compression (heuristic + sidecar) |
| `server/src/action/`, `regex/`, `macros/`, `textmatch/` | Reply-block strip/parse/dispatch, two-section regex rules (request patching + response transforms), macro expansion, keyword + BM25 matching |
| `server/src/chatsettings/`, `defaults/`, `jsonc/`, `apperr/` | Per-chat keys + sparse merge, shipped-defaults loader, JSONC parsing, error sentinels |
| `server/src/identity/`, `library/`, `bundle/` | Date-code names, shared import rules, tar.zst bundles |
| `server/src/imageasset/`, `media/`, `modelinfo/`, `notify/` | Tagged galleries, generated asset store, LiteLLM metadata cache, change bus |
| `server/src/tokenizer/`, `refs/`, `fsutil/` | Token counting, shared reference readers, bounded file copies |
| `server/cmd/docsgen/`, `dbtool/`, `covercheck/` | Documentation extractor, DB integrity/backups, coverage floors |
| `webui/app/src/` | Lit frontend source |
| `webui/app/src/components/` | Screens, panels, shared UI primitives |
| `webui/app/src/state/` | Store, controllers, reply runtime, health monitor, navigation, queue |
| `webui/app/src/api/` | Typed REST client and SSE helpers |
| `scripts/` | Build, check, docs, and E2E harnesses |
| `docs/` | This documentation set |
| `defaults/` | Shipped `defines/` (prompt text) + `configs/` (settings), plus the universe and character template folders |
| `builds/` | Packaged runtime output (gitignored) |

## Where to change things

- **New route:** `server/src/httpapi/httpapi.go` for registration, a resource file
  for the handler, then regenerate routes docs and update [routing.md](routing.md)
  if the route group or behavior changed.
- **New account/auth behavior:** `server/src/auth/` (`session_tokens.go` for the
  access/refresh envelope and rotation), `storage/system.go` +
  `storage/system_session.go` (accounts vs login families/tokens), and the
  global routes (`httpapi/auth_routes.go`, `account_routes.go`,
  `admin_routes.go`, dispatcher in `dispatch.go`); see [auth.md](auth.md).
- **New per-profile behavior:** add it to `space.Space`; all app routes already
  run inside the authenticated profile space.
- **New table/column:** append a migration in `server/src/storage/migrations.go`,
  bump the version, update the final `schema.go` shape if it is a fresh baseline
  column, then regenerate docs.
- **New manager/package:** follow `httpapi → managers → storage`; only `storage`
  imports `database/sql`. Wire it in `main.go` and `httpapi.Deps`, then update
  [systems.md](systems.md) and the package graph.
- **New prompt block/system:** append a contributor in
  `server/src/scroll/contributors.go` (the slice order is the prompt order) and
  extend the order test in `scroll_test.go`. Per-chat keys and sparse overrides
  belong in `server/src/chatsettings`, not in ad-hoc string literals.
- **New per-chat setting:** add the key + patch struct in `chatsettings`, reuse
  `MergeJSON` for the stored override, and expose the effective value through
  `SessionInfo` (or a dedicated GET) for the UI.
- **Image command/focus behavior:** the composer parser, help text, and reserved
  tokens live in `webui/app/src/state/commands.ts`; the server mirror for regex
  rules is `server/src/chat/regex_commands.go`. Focus references, the
  `Image focus: ` slot, and textgen pre/post composition live in
  `server/src/chat/image_settings.go` + `image_prompt.go`, with shipped text and
  the default focus map in `defaults/defines/instructions.json user.image`.
- **New frontend screen:** add a component under `webui/app/src/components/`,
  register any child window in `router.ts`, and render it from `app-shell` or
  `app-overlays`. Update [routing.md](routing.md) if routing changes.
- **New shared UI primitive:** put it next to the existing primitives; add a
  happy-dom component test when it owns behavior.
- **Temporary code:** add a short comment with the removal condition; the
  generated registry picks up the marker.

## Invariants to preserve

- `storage` is the only package importing `database/sql`.
- SQLite handles use `SetMaxOpenConns(1)` and WAL mode, open with
  `_txlock=immediate`, and use `storage.BeginRead`/`BeginChatRead` for
  multi-statement read snapshots (`BEGIN` + `query_only`).
- Migrations are append-only. Version 1 is the baseline; never edit it once
  released.
- Prompt block order is cache-critical: static → scroll → transient → volatile.
- Every chat mutation takes the stripped per-chat lock; never hold it across
  provider calls.
- Write routes use strict JSON decode with a 64 MB cap; request IDs and panic
  recovery live in `httpapi.Wrap`.
- Served asset paths must resolve under the data directory.
- `readme.md` is canonical; generated docs are derived.
- Runtime configuration has one owner: API rows, connection `config`/`params`
  (`params.chat`/`params.image`), profile `user.config`, chat settings, universe
  cards, or shipped defaults. Read connection chat options through
  `api.ChatOptionsFromParams` / `ResolvedConnection.ChatOptions()`; never build
  a parallel provider-option object or a local cap/timeout that shadows an
  existing setting. A second owner is a bug; see [plans/scoped-configuration.md](plans/scoped-configuration.md)
  (execution) and [plans/config-ownership.md](plans/config-ownership.md) (the
  `CO-*` audit appendix), D-145.

## Working style

- Ask before implementing when a request has large ambiguous aspects, changes
  behavior across subsystems, or has several plausible directions. Use the
  question tool and state the options; minor local details can proceed.
- "Planning only" means record the plan, not implement it.
- Reuse the existing seam; record a gap in the Unverified / old section of
  [PLAN.md](plans/PLAN.md) before inventing a parallel mechanism.

## Documentation workflow

1. Change code.
2. Run `scripts/docs` to regenerate `docs/generated/`.
3. If behavior or ownership changed, update the relevant curated doc.
4. If something is intentionally postponed, add or update a `D-###` entry in
   the Unverified / old section of [PLAN.md](plans/PLAN.md).
5. At a checkpoint, update [plans/PLAN.md](plans/PLAN.md), append one compact
   entry to `docs/archive/logs/YYYY-MM-DD.md`, and prune
   [scratchpad.md](scratchpad.md).
6. Run `scripts/check` before committing.
