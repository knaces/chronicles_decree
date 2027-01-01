# Scripts (root orchestration)

Repo-level scripts that orchestrate projects and packaging: build all projects, cross-project verification, docsgen/contract checks, version stamping, and assembling `dist/` release bundles (server binary, `themes/<theme>/` UI builds, defaults, companion, packaging assets). They own no product behavior.

- **Project-internal build/test scripts live inside each project**: `server/` (Go module + any `server/scripts/`), `ui/<project>/` (`package.json` scripts + project `scripts/` for boundary lint, wrapper allowlist, dependency manifest, contract checks), `companion/` (setup/venv/test scripts). Root scripts only call them.
- **Output ownership:** intermediates stay project-local (`server/build/<os>-<arch>/`, `ui/<project>/dist/`); repo root `dist/` holds completed bundles/archives only; root build carries no own intermediate folder.
- **`dist/<os>-<arch>/` can hold a user's data:** only `bundle.mjs` writes there; no script deletes or archives the folder as a whole.
- PowerShell-first on Windows with mirrored `.sh` variants where practical; logs go to temp paths; no network access unless stated.
- Detailed ownership and commands: [ddecr_architecture.8](../.chronicles_code/designs/ddecr_architecture.md), [ddecr_architecture.10](../.chronicles_code/designs/ddecr_architecture.md).
