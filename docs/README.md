# Documentation

`readme.md` at the repository root is canonical for structure and design. This
folder holds the working documentation set:

- **Curated docs** explain intent, flows, decisions, and ownership. They are
  edited by hand when behavior or direction changes.
- **Generated docs** are facts extracted from code and the live schema. Do not
  edit them; regenerate with `scripts/docs.ps1` / `scripts/docs.sh`.
- **Archive** holds retired material for historical context only.

## Start here

| Doc | Purpose |
|---|---|
| [agent-reference.md](agent-reference.md) | Repo map, commands, environment quirks, where to change things |
| [auth.md](auth.md) | Modes, accounts, sessions, per-profile spaces, LAN |
| [sharing.md](sharing.md) | Export/import bundles and the shared folder |
| [deploy.md](deploy.md) | Linux build, systemd install, configuration, backup/upgrade |
| [systems.md](systems.md) | Conceptual subsystems, request/reply flows, prompt order |
| [database.md](database.md) | SQLite tiers, lifecycle, migrations, table ownership |
| [routing.md](routing.md) | HTTP/SSE/static routing and frontend URL/window routing |
| [performance.md](performance.md) | Pull windows, virtual scroller, benchmarks |
| [testing.md](testing.md) | Test layers, commands, coverage, E2E harness |
| [history.md](history.md) | Phase milestones and key decisions |
| [deferred.md](deferred.md) | Deferred work with stable IDs and triggers |
| [temporary-code.md](temporary-code.md) | TODOs, stubs, shims, and removal criteria |
| [scratchpad.md](scratchpad.md) | Ephemeral working notes; never authoritative |

## Plans

| Plan | Scope |
|---|---|
| [plans/foundation-consolidation.md](plans/foundation-consolidation.md) | Phases 18–21: shared primitives, provider registries, prompt-pipeline unification, manager compartmentalization. Absorb into `history.md` as stages land. |
| [plans/identity-and-sharing.md](plans/identity-and-sharing.md) | Creation-time date-code prefixes on universe/character names and the zstd group-folder import/export contract. |

## Generated docs

| Doc | Contents |
|---|---|
| [generated/database.md](generated/database.md) | Final tables, columns, indexes, foreign keys, schema versions |
| [generated/routes.md](generated/routes.md) | HTTP routes with handlers/source lines; frontend window/overlay kinds |
| [generated/packages.md](generated/packages.md) | Package inventory, internal imports, Mermaid graph |
| [generated/tests.md](generated/tests.md) | Go and webui test inventory |
| [generated/temporary-code.md](generated/temporary-code.md) | Marker registry with file:line |

## Rules

1. **Never hand-edit `docs/generated/`.** Change the source and regenerate.
2. Generated output must be deterministic; there are no timestamps.
3. Curated docs link to generated facts instead of copying tables.
4. `scratchpad.md` is pruned at phase boundaries; promoted notes move into a
   curated doc or the deferred list.
5. Update `history.md` and `deferred.md` at the end of a phase, not per commit.
6. Mark temporary code with a removal condition. The generated registry finds
   `TODO`, `FIXME`, `XXX`, `HACK`, and known stub markers.
7. `readme.md` remains canonical. If a curated doc and `readme.md` conflict,
   fix `readme.md` first, then the curated doc.

## Commands

```bash
# from the repo root
./scripts/docs.sh            # regenerate docs/generated
./scripts/docs.sh --check    # verify committed generated docs are current
./scripts/check.sh           # gofmt/vet/test/lint/docs + webui tsc/tests/build
./scripts/backup.sh          # VACUUM INTO backup + manifest
```

PowerShell:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\docs.ps1
powershell -ExecutionPolicy Bypass -File .\scripts\docs.ps1 -Check
powershell -ExecutionPolicy Bypass -File .\scripts\check.ps1
```

## Archive

`archive/architectural-spec.txt` is the retired architectural text export. It is
kept for historical reference only and is **not** authoritative. New design
notes belong in `readme.md` or the curated docs above.
