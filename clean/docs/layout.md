# Project layout

| Path | Owns | First doc |
|---|---|---|
| `server/` | Go API server (UI-agnostic): REST, LLM streaming, generic UI-state datastore, generic static UI host, SQLite, companion supervision | [../server/AGENTS.md](../server/AGENTS.md) |
| `ui/` | UI projects container (independent projects like `companion/`): each subfolder is its own project/theme; shared theme-hosting convention only | [../ui/AGENTS.md](../ui/AGENTS.md) |
| `ui/default/` | Primary/default UI project (Vue 3 + OpenVue + Pinia/Dexie sync); theme id `default`, served at `/` | [../ui/default/AGENTS.md](../ui/default/AGENTS.md) |
| `companion/` | Optional Python compression sidecar | [../companion/AGENTS.md](../companion/AGENTS.md) |
| `defaults/` | Shipped JSON/JSONC content, prompt templates, seed universes/characters/lorebooks | [../defaults/AGENTS.md](../defaults/AGENTS.md) |
| `scripts/` | Root orchestration/release scripts: build all projects, cross-project verify/docsgen/version/changelog, assemble `dist/` | [../scripts/AGENTS.md](../scripts/AGENTS.md) |
| `packaging/` | Installer, container, release assets | [../packaging/AGENTS.md](../packaging/AGENTS.md) |
| `docs/` | Cross-cutting architecture, principles, glossary, verification, plans | [ARCHITECTURE.md](ARCHITECTURE.md) |
| `build/` | Generated build output (gitignored) | - |
| `dist/` | Generated release artifacts (gitignored) | - |

## Ownership rules

- Each source folder owns its design pages under `<folder>/docs/`; cross-cutting docs link, never restate. Project-specific documentation is read only when working in that project (server docs for server work, `ui/<project>/docs` for that UI project, companion docs for the sidecar).
- Each project/folder owns its own dependencies/lockfile, build/test scripts, and internal scripts folder (e.g. `ui/default/scripts/`, `server/scripts/` when needed, `companion/` setup scripts). Root `scripts/` only orchestrates projects, docsgen/checks, versioning, and release packaging.
- Each folder has one `AGENTS.md` (<= 25 lines): what lives here, folder-specific commands/rules, links to its design pages.
- Root `AGENTS.md` carries only universal rules and the map. Folder rules load only when working in that folder.
- Generated reference output (routes, request shapes, DB schema, tests, packages) lives under `docs/generated/` and is never hand-edited.
- The server's generic static host serves a configured themes root containing one folder per UI project build (packaged `themes/<theme>/`; the default project included as primary served at `/`, others at `/<theme>/`) with direct file access, index resolution, and optional HTML-only fallback. UI projects are independent projects under `ui/` (like `companion/`), share only the server API contract, and the server knows nothing about their routes, framework, or state implementation.
