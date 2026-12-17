# W9 cutover reconciliation

**Status:** complete. **Scope:** repair the gaps found after S6 W9 cutover finalize: uncommitted git baseline, repo-root `build/` staging with no project-local outputs, broken Git Bash UI base `/Git/`, mixed/stale bundles, shipped `defaults/AGENTS.md`, and planning-doc drift.

## Folder contract (decided)

- `server/build/<os>-<arch>/chronicles[.exe]` -- server-owned Go cross-build intermediates (gitignored).
- `ui/default/dist/` -- UI-owned Vite output (gitignored); copied to `dist/<target>/themes/default/`.
- `companion/` -- sources only, no build output.
- `dist/<os>-<arch>/` + `dist/chronicles-<version>-<os>-<arch>.{tar.gz,zip}` -- completed packages assembled by root `scripts/build.*` and `packaging/archive.*`.
- No repo-root `build/` folder.

## Phases

- `[x]` **Phase 1 - Build layout, guards, bundle hygiene:** `scripts/build.ps1`, `scripts/build.sh`, `.gitignore`, `.github/workflows/ci.yml`.
  - Intermediates move to `server/build/<target>/` and `ui/default/dist/`; root `build/` dropped.
  - `build.sh` sets `MSYS2_ENV_CONV_EXCL=UI_BASE` so Git Bash keeps base `/`.
  - Build asserts UI `index.html` references `/assets/` and excludes `defaults/AGENTS.md` from bundles.
  - CI release checks add base + no-AGENTS assertions.
- `[x]` **Phase 2 - Docs reconciliation:** `docs/layout.md`, `server/docs/tooling.md`, `server/AGENTS.md`, `scripts/AGENTS.md`, `packaging/README.md`, `docs/plans/recreation.md`, `docs/plans/implementation-roadmap.md`, `docs/plans/PLAN.md`.
- `[x]` **Phase 3 - Commit, rebuild, verify:** clean-room baseline committed (`a634dc2`); old `build/`/`dist/`/`ui/default/dist/` removed; both targets rebuilt; archives regenerated; loopback packaged-binary smoke; root verify; changelog.

**Touched files:** `scripts/build.{ps1,sh}`, `.gitignore`, `.github/workflows/ci.yml`, `docs/layout.md`, `server/docs/tooling.md`, `server/AGENTS.md`, `scripts/AGENTS.md`, `packaging/README.md`, `docs/plans/{recreation,implementation-roadmap,PLAN}.md`, `docs/changelog/2026-12-17.md`.

## Established decisions, invariants & deviations

- Root `dist/` is the only repo-root output folder and holds completed packages only; intermediates are project-local.
- Git Bash (MSYS2) rewrites env values equal to `/` for path-like names; `UI_BASE` must be in `MSYS2_ENV_CONV_EXCL` for `build.sh`.
- Build fails on wrong UI base (anything but `/assets/...`) and on `AGENTS.md` under bundled `defaults/`; Git Bash `/Git/` bundles from S6 were generated before these guards.
- `packaging/` was already complete/consistent; no changes needed beyond README verification wording.

## Verification evidence

- Root `scripts/verify.ps1`: exit 0 (server gofmt/vet/build/test/docsgen check + UI typecheck/tests/boundary/allowlist/deps/contract).
- `bash -n` on `scripts/build.sh`, `packaging/archive.sh`, `packaging/linux/install.sh`, `packaging/container/entrypoint.sh`: exit 0.
- `scripts/build.ps1` both targets: exit 0; UI base `/assets/` in both bundles; identical theme trees (135 files, 0 hash diffs); no `AGENTS.md` in `dist/`; `VERSION` == `chronicles.exe -version`.
- `packaging/archive.ps1`: created `dist/chronicles-<version>-{linux-amd64.tar.gz,windows-amd64.zip}`.
- Loopback smoke from `dist/windows-amd64/`: boot OK, `/` serves packaged UI with `/assets/` base, referenced JS asset returns 200.
- Not executable on this host: `install.sh --check/--dry-run` (ELF binary on Windows), Docker build (no daemon), `archive.sh` zip path; covered by CI `release-linux` job and Linux hosts.
