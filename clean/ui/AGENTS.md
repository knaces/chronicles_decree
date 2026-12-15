# UI projects

`ui/` is a container of independent UI projects (separate projects like `companion/`). Each project is its own app: own `package.json`/lockfile, `AGENTS.md`, `docs/`, source, and build output. Projects may use different libraries/frameworks or the same framework with a different design, and share only the server API contract and the theme-folder serving convention.

## Projects

- `default/` - primary/default UI project (Vue 3 + OpenVue/PrimeVue-compatible; one Pinia/Dexie sync host). Read [default/AGENTS.md](default/AGENTS.md) before working in it.

## Theme hosting contract

- Each project builds one static folder; builds are collected under the server's themes root (packaged as `themes/<theme>/`), with the default project included and served at `/`.
- Server routing is generic: `/` and unmatched normal paths serve the default theme; `/<theme>/...` serves that theme folder with direct file access, index resolution, and optional HTML-only fallback inside the theme; API routes always win. The server knows only folder names and build files, never project internals.
- The project's build/router base matches its serving path (`/` for the primary default; `/<theme>/` under a prefix); API calls always target the server origin root independent of the UI base; assets/workers stay real same-origin files under the theme base.
- Each project uses its own `ui` owner id in the generic UI-state datastore; projects never import each other's code or share build artifacts or lockfiles.
- Each project owns its internal docs (`ui/<theme>/docs/`), `package.json` scripts, and project `scripts/` (build/test/lint checks); root `scripts/` only packages builds into release bundles.
- This file owns only the multi-project convention and links; project rules live in each project's `AGENTS.md` and `docs/`.
