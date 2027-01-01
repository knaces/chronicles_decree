# Server

Go API server: REST, modern HTTP streaming for LLM chat, generic namespaced UI-state datastore, static UI host for any UI build, SQLite storage tiers, optional companion supervision.

## Rules

- UI-agnostic: never reference UI projects, frameworks, routes, or UI storage implementation; the generic static host and generic UI-state datastore are the only UI-related managers (default UI lives in `../ui` as a separate project like `../companion`).
- Shipped defaults are server files under `defaults/` (JSONC config catalogs, defines, template catalogs); rules in [defaults/AGENTS.md](defaults/AGENTS.md).
- `storage` is the only package importing `database/sql`; `httpapi` the only HTTP body decoder; `api` the only provider protocol speaker; `scroll` the only owner of prompt order and budgets.
- Each aggregate has one owning manager; writes go through it; no cross-package table access or second writer.

## Commands (from `server/`)

- Build/vet: `go build ./...`, `go vet ./...`
- Tests: `go test ./...` (targeted: `go test ./<pkg> -run <Test> -v`)
- Cross-build output (gitignored) is `server/build/<os>-<arch>/`; root `scripts/build.*` invokes `go build` and assembles `dist/` packages.
- Server-internal build/test tooling (module, any `server/scripts/`) lives here; root `scripts/` only orchestrates/packages.
- Windows: prepend `C:\Program Files\Go\bin` to PATH in non-interactive shells; save files UTF-8; use the edit tool for changes.

## Designs

- Map of the app and its designs: [ddecr_map](../.chronicles_code/designs/ddecr_map.md); architecture: [ddecr_architecture](../.chronicles_code/designs/ddecr_architecture.md).
- Guides for card authors: [docs/](docs/).
