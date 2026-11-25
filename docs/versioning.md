# Versioning

> **Status:** policy note (2026-11-18). The architecture is close to a stable
> shape, but the system is still undeployed. This records what is versioned,
> what a bump means, and the point where compatibility starts. Per-tier facts
> stay in [database.md](database.md) and [sharing.md](sharing.md); this page is
> the cross-cutting policy.

## Why now

The layers have settled: `storage` owns SQL, managers own domains, the Scroll is
read-only with an ordered contributor list, and the HTTP surface carries stable
error codes. That is the right moment to stop changing version **semantics**
informally. Before the first tag, schemas may still be rebuilt and APIs may
still change shape; after the first compatibility promise, every shape change
needs a migration and an import path. The rules below make that boundary
explicit instead of discovering it during a deployment.

## Version surfaces

| Surface | Current | Source of truth | Rule |
|---|---|---|---|
| Build / release | `v0.1.0` (first tag, 2026-11-21) | `main.buildVersion`, `-version`, `builds/<target>/VERSION` | SemVer from the first tag; build stamps `git describe --tags --always --dirty` or an explicit `--version` / `-Version`. |
| System schema | 3 | `server/src/storage/migrations.go` | Append-only migrations; one transaction per version. |
| Profile schema | 20 | same | Same rule; profile DBs are per user. |
| Chat schema | 9 | same | Same rule; chat DBs are per chat. |
| Bundle format | 3 | `server/src/bundle/bundle.go` | Incompatible archive layout changes bump `Version`; the importer accepts v2 archives (no integrity list) and rejects unknown newer formats with a clear error. |
| Entity revision | free-form dotted numeric | `created_by` + `version` on universe/character cards | Content revision, not the app version; only a same-creator, strictly higher version upgrades in place. |
| HTTP API | unversioned | `server/src/httpapi` routes | Server and UI ship together. No `/v1` prefix until an external API client exists. |
| Defaults / config | additive keys | `defaults/configs/app.json`, `user.config` | Never reuse or repurpose a key; normalize old spellings in one reader; remove a spelling only on a major. |
| Prompt text | not versioned | `defaults/defines/*.json` + profile overrides | Text changes are behavior changes: record them in the day's `docs/archive/logs/YYYY-MM-DD.md` entry, do not encode them in a schema version. |

## Changelog

There is no `CHANGELOG.md` yet; do not add one speculatively. If release-level
history gets a real consumer (human or LLM), add a root-level `CHANGELOG.md` with
one section per released version/tag. It is an application file: not part of
the docs index, not an agent read target, and never used for current behavior.
When it grows, move closed major-version sections to
`docs/archive/notes/changelog/`.

## Rules

1. **Code is the version source.** Schema constants and `bundle.Version` are
   authoritative; curated docs mirror them and are updated in the same change
   (`docs/database.md`, this page, generated docs via `scripts/docs`).
2. **Migrations are append-only.** Never edit a released migration. Pre-1.0 a
   shape change may rebuild dev databases instead of migrating, but the version
   must still bump so stale data fails loudly rather than being read as the new
   shape.
3. **Compatibility begins at 1.0.** Until then dev data is disposable and the
   deletion of compatibility shims is preferred over keeping two code paths.
   At 1.0, a data directory must survive an upgrade: schema migrations run
   forward, importers read the previous bundle format, and backup/restore is a
   release gate.
4. **Interchange formats carry their own version.** A bundle/manifest says
   `format` and `version`; the exporter always writes the current version and
   the importer names both the format and the version it rejected. Do not infer
   a format version from app version.
5. **Entity `version` is content revision.** `created_by` + dotted-numeric
   `version` decide whether a shared sheet/card updates in place. It is never
   used to gate schema or archive compatibility.
6. **One source of truth per mechanism.** If a version is needed in more than
   one place (server, UI, docs), expose or derive it rather than copying a
   literal. No version is duplicated in a prompt default or a route handler.
7. **Tag only a clean tree.** A release tag is annotated (`vMAJOR.MINOR.PATCH`)
   and the packaged `-version` output must equal the tag. Pre-release suffixes
   (`v0.2.0-rc.1`) are allowed while the structure is settling.
8. **No silent compatibility debt.** A deliberate temporary reader (old config
   spelling, old bundle layout) is marked with its removal condition in
   [temporary-code.md](temporary-code.md); it does not become permanent.

## Version bump checklist

- [ ] Schema shape changed: append a migration, bump the tier version, update
      the final `schema.go` baseline, regenerate `docs/generated/database.md`.
- [ ] Bundle/manifest shape changed: bump `bundle.Version`, add an import test
      for the new and rejected versions.
- [ ] Config key added/renamed: write through the one normalization reader and
      keep the old spelling readable until a tagged release removes it.
- [ ] Shared entity shape changed: decide whether `created_by`/`version`
      semantics change (usually they do not).
- [ ] Release: annotated SemVer tag, clean tree, package `VERSION`, and
      `chronicles-server -version` verified against the tag.
- [ ] Docs: this page, `database.md`, `sharing.md`, `deploy.md`, and the
      `docs/archive/logs/YYYY-MM-DD.md` entry updated where the change is
      user-visible.

## Recommended sequence

1. The first hardening wave
   ([foundation-hardening.md](plans/foundation-hardening.md)) landed 2026-11-21
   and the follow-up ([foundation-replan.md](plans/foundation-replan.md)) closed
   2026-11-22. `v0.1.0` is tagged; do not call it 1.0 yet.
2. Keep rebuilding dev schemas freely under `0.x`, with the version bump rule
   above so incompatible data is never read silently.
3. Declare `v1.0.0` only when all three are true: a schema migration path has
   been exercised on a copy of a real data directory, sharing bundles import
   across a version boundary, and backup/restore is usable by an operator
   (D-020).
