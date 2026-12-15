# Tooling: build, docs generation, packaging, versioning

**Purpose.** Provide checked-in scripts for build/verify/docs/version, generate reference docs from code so they cannot drift, and package releases. Tooling keeps code and docs honest without becoming a second product.

## Scripts and build ownership

- **Root scripts orchestrate/publish:** `build` cross-builds the server (`CGO_ENABLED=0`), builds UI projects into theme folders (`themes/<theme>/`, default included as primary), stamps version from `git describe --tags --always --dirty` (or explicit version/flag) into the binary and `VERSION`, and assembles `dist/<target>/` with `defaults/`, the themes root, companion sources/setup scripts, and platform packaging assets. Root `verify` runs project verify commands plus docsgen/contract checks; `docs` runs docsgen (generate or `-check`); `changelog` rotates/appends entries.
- **Projects own internal build/test scripts:** `server/` (Go module + `server/scripts/` when added), `ui/<project>/` (`package.json` scripts + project `scripts/` for its build/test/lint/contract checks), `companion/` (venv/setup/test scripts). Root scripts call them and never duplicate internal steps.

## Docs generation

- One generator produces `docs/generated/`: DB schema from real fresh stores, route table from route registration, **request and response** shapes for every route (including job and stream endpoints), defaults catalog, package/dependency graph, test inventory. Generated files are never hand-edited; `-check` fails on drift.
- Contract checks verify docs structure (ownership, links, ASCII) and that every package has an owning design page. Checks target the current folders only; no legacy UI scan.

## Packaging and versioning

- Layout: `build/` intermediate output, `dist/` stamped release bundles, `packaging/` installer/container assets consuming `dist/`.
- Linux install creates a service user, a private data directory, documented env/flags precedence, and a systemd restart policy; `VERSION` and `-version` must match the build tag.
- Pre-1.0: version bumps make stale data fail loudly; schema tiers version independently; bundle formats carry their own version.
- Deployment overrides are validated defaults (see configuration).

## Ownership

| Concern | Owner | Rule |
|---|---|---|
| Root orchestration/release scripts | root `scripts/` | build all, verify, docsgen, version, changelog, package; call project scripts; no duplicated internal steps |
| Internal build/test scripts | each project (`server/`, `ui/<project>/`, `companion/`) | own deps/lockfiles/scripts/docs; root does not own their internals |
| Generated reference docs | docs generator | `-check` runs in verification |
| Release bundles and installers | packaging | consumes `build/` and `dist/`; no product rules |
| Version stamping | build script | matches git tag and packaged VERSION |

## Invariants

- Docs generation covers every registered route's request and response shape; a route without a shape fails the check.
- Build is reproducible from a clean checkout with defaults and UI build present; missing companion source fails packaging.
- No manual edits to `docs/generated/`.

## Failure modes

- docsgen drift -> `-check` fails naming the differing file; regenerate.
- Missing UI project build/defaults/companion at packaging -> fail early with the missing path.
- Version mismatch between binary, tag, and `VERSION` -> build/packaging failure.

## Future hooks

- **D-015** is solved by generating request and response shapes for all routes including job/stream handlers.
- New generated sections (stream event catalogue, capability matrix) follow the generate-and-check contract.
- **D-087** packaging options stay in `packaging/`.

## Dropped legacy

- Forced browser E2E/parity/baseline pipelines and coverage floors; turn-flow id checkers; scans of the legacy Lit/React UI; `templates/` vs `defaults/` naming drift; hand-maintained request-shape lists.
