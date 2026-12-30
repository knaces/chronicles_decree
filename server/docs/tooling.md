# Tooling: build, docs generation, packaging, versioning

**Purpose.** Provide checked-in scripts for build/verify/docs/version, generate reference docs from code so they cannot drift, and package releases. Tooling keeps code and docs honest without becoming a second product.

## Scripts and build ownership

- **Root scripts orchestrate/publish:** `build` cross-builds the server (`CGO_ENABLED=0`) into `server/build/<target>/`, builds UI projects (`npm run build` -> `ui/<project>/dist/`), stamps the version (below) into the binary and the bundle's `VERSION`, and assembles completed packages in `dist/<target>/` with `LICENSE`, `THIRD_PARTY_NOTICES.txt`, `defaults/` runtime content from `server/defaults/` (folder docs excluded), the primary UI build as `themes/nuxtui/`, companion sources/setup scripts, and platform packaging assets. Root `verify` runs project verify commands plus docsgen/contract checks; `docs` runs docsgen (generate or `-check`).
- **What belongs to a bundle:** people start the program where it was built, so `dist/<target>/` can hold their `data` and installed companion packages. Both build scripts assemble in `server/build/<target>/bundle/`; `scripts/bundle.mjs` then puts it in place. It writes `dist/<target>.files`, the list of what the bundle put there, and replaces, removes, and archives only those files. It stops before any change while the program runs from that folder.
- **Version:** the root `VERSION` file is the only source (`1.0.0-beta.N`, or `-alpha.N`; plain `1.0.0` only when the user confirms it). A build of the commit tagged `v<version>` carries it as it is; any other build adds `+<commit>` (`.dirty` with uncommitted changes); `--version` / `-Version` overrides. Sign-in after an update follows the hash of the executable and UI entry page (`buildID`), not this text. `package.json` versions are npm metadata and nothing reads them.
- **Projects own internal build/test scripts:** `server/` (Go module + `server/scripts/` when added), `ui/<project>/` (`package.json` scripts + project `scripts/` for its build/test/lint/contract checks), `companion/` (npm build/test). Root scripts call them and never duplicate internal steps.
- **Root build commands:** `scripts/build.ps1 [-Target <os>-<arch>] [-Version <v>]` / `scripts/build.sh [--target <os>-<arch>] [--version <v>]`; default targets `linux-amd64`, `windows-amd64`; intermediates stay project-local (`server/build/<target>/`, `ui/nuxtui/dist/`); completed bundles `dist/<target>/`; missing required input fails early naming the path (exit 1), bad flag/version exits 2.

## Docs generation

- One generator produces `docs/generated/`: DB schema from real fresh stores, route table from route registration, **request and response** shapes for every route (including job and stream endpoints), defaults catalog, package/dependency graph, test inventory. Generated files are never hand-edited; `-check` fails on drift.
- Contract checks verify docs structure (ownership, links, ASCII) and that every package has an owning design page.

## Packaging and versioning

- Layout: per-project intermediates (`server/build/<target>/`, `ui/<project>/dist/`), root `dist/` completed bundles/archives, `packaging/` installer/container assets consuming `dist/`.
- Linux install creates a service user, a private data directory, documented env/flags precedence, and a systemd restart policy; `VERSION` and `-version` must match the build tag.
- The app is AGPL-3.0 (root `LICENSE`), commercial use included: who shares or hosts a changed version offers its source. Every bundle, install and image carries the text, and Settings > About links the source.
- Every bundle, install and image carries a `THIRD_PARTY_NOTICES.txt` that `scripts/notices.mjs` writes in the build: the Go modules linked for that target, the npm packages Vite put into the UI (`bundled-packages.json`), and the texts kept by hand (`server/THIRD_PARTY_NOTICES.txt`, `packaging/notices/`). A part without a license text fails the build.
- Pre-1.0: version bumps make stale data fail loudly; schema tiers version independently; bundle formats carry their own version.
- Deployment overrides are validated defaults (see configuration).

## Ownership

| Concern | Owner | Rule |
|---|---|---|
| Root orchestration/release scripts | root `scripts/` | build all, verify, docsgen, version, package; call project scripts; no duplicated internal steps |
| Internal build/test scripts | each project (`server/`, `ui/<project>/`, `companion/`) | own deps/lockfiles/scripts/docs; root does not own their internals |
| Generated reference docs | docs generator | `-check` runs in verification |
| Release bundles and installers | packaging | consumes `dist/`; no product rules |
| Version stamping | build script | matches git tag and packaged VERSION |

## Invariants

- Docs generation covers every registered route's request and response shape; a route without a shape fails the check.
- Build is reproducible from a clean checkout with defaults and UI build present; missing companion source fails packaging.
- Root build asserts that the UI `index.html` references `/nuxtui/assets/`: a UI build takes its address from the name of its project folder.
- An installer or an update replaces the shipped theme folder only; other folders in `themes/` belong to the owner.
- Release bundles ship `server/defaults/` runtime content only; folder docs (`AGENTS.md`) never enter `dist/`.
- No manual edits to `docs/generated/`.
- No script deletes a `dist/<target>/` folder or packs one whole; an archive never holds `data`.

## Failure modes

- docsgen drift -> `-check` fails naming the differing file; regenerate.
- Missing UI/project build or defaults/companion at packaging -> fail early with the missing path.
- Wrong UI base (`/<dir>/assets/...`) or shipped `AGENTS.md` -> build fails before `dist/` assembly.
- Program running from `dist/<target>/` -> the build stops before it starts and names the program.
- No `dist/<target>.files` -> archiving stops; build again.
- Version mismatch between binary, tag, and `VERSION` -> build/packaging failure.

## Future hooks

- New generated sections (stream event catalogue, capability matrix) follow the generate-and-check contract.
- Packaging options stay in `packaging/`.
