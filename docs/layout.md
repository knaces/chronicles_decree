# Project layout

| Path | Owns | First doc |
|---|---|---|
| `server/` | Go API server (UI-agnostic): REST, LLM streaming, generic UI-state datastore, generic static UI host, SQLite, companion supervision | [../server/AGENTS.md](../server/AGENTS.md) |
| `server/defaults/` | Shipped JSON/JSONC content owned by the server: prompt templates, seed universes/characters/lorebooks, settings catalogs | [../server/defaults/AGENTS.md](../server/defaults/AGENTS.md) |
| `server/build/` | Generated Go cross-build output (gitignored): `<os>-<arch>/chronicles[.exe]` | - |
| `ui/` | UI projects container (independent projects like `companion/`): each subfolder is its own project/theme; shared theme-hosting convention only | [../ui/AGENTS.md](../ui/AGENTS.md) |
| `ui/default/` | Primary/default UI project (Vue 3 + OpenVue + Pinia/Dexie sync); theme id `default`, served at `/`; Vite build output in `ui/default/dist/` (gitignored) | [../ui/default/AGENTS.md](../ui/default/AGENTS.md) |
| `ui/nuxtui/` | Sister UI project (Nuxt UI v4 + Tailwind v4 + carried-over SharedWorker/Dexie/Pinia sync); theme id `nuxtui`, served at `/nuxtui/`; Vite build output in `ui/nuxtui/dist/` (gitignored); `ui/default` stays default at `/` until explicit cutover | [../ui/nuxtui/docs/AGENTS.md](../ui/nuxtui/docs/AGENTS.md) |
| `companion/` | Optional Python compression sidecar | [../companion/AGENTS.md](../companion/AGENTS.md) |
| `scripts/` | Root orchestration/release scripts: build all projects, cross-project verify/docsgen/version/changelog, assemble `dist/` | [../scripts/AGENTS.md](../scripts/AGENTS.md) |
| `packaging/` | Installer, container, release assets | [../packaging/AGENTS.md](../packaging/AGENTS.md) |
| `docs/` | Cross-cutting architecture, principles, glossary, verification, plans | [ARCHITECTURE.md](ARCHITECTURE.md) |
| `dist/` | Completed release packages (gitignored): `dist/<os>-<arch>/` bundles and `chronicles-<version>-<os>-<arch>` archives | - |

## Ownership rules

- Each source folder owns its design pages under `<folder>/docs/`; cross-cutting docs link, never restate. Project-specific documentation is read only when working in that project (server docs for server work, `ui/<project>/docs` for that UI project, companion docs for the sidecar).
- Each project/folder owns its own dependencies/lockfile, build/test scripts, internal scripts folder (e.g. `ui/default/scripts/`, `server/scripts/` when needed, `companion/` setup scripts), and build output folder (`server/build/`, `ui/<project>/dist/`). Root `scripts/` only orchestrates projects, docsgen/checks, versioning, and release packaging; repo root `dist/` holds completed packages only.
- Each folder has one `AGENTS.md` (<= 25 lines): what lives here, folder-specific commands/rules, links to its design pages.
- Root `AGENTS.md` carries only universal rules and the map. Folder rules load only when working in that folder.
- Generated reference output (routes, request shapes, DB schema, tests, packages, machine-readable `http-contract.json`) lives under `docs/generated/` and is never hand-edited.
- The server's generic static host serves a configured themes root containing one folder per UI project build (packaged `themes/<theme>/`; the default project included as primary served at `/`, others at `/<theme>/`) with direct file access, index resolution, and optional HTML-only fallback. UI projects are independent projects under `ui/` (like `companion/`), share only the server API contract, and the server knows nothing about their routes, framework, or state implementation.
