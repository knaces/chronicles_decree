# Libraries sharing

## Status

current

## Scope

Import and export behavior for shareable library entities: collision modes, identity naming, JSON bundles, tar.zst archives, and the shared file-exchange folders.
The entity contracts are [libraries.md](libraries.md); storage tiers are [data.md](data.md).

## Owners

`library` (import decision and naming contract), `identity` (date codes, allocation, fingerprints, versions), `bundle` (archive format and manifest).

## Overview

One collision decision serves universes, characters, promptbooks, and user lorebooks: identical content is a duplicate, a newer same-creator version updates, and otherwise the caller's mode decides.
Identity is part of the stored name, so exports, references, and folders keep working without a separate key.
JSON bundles are the primary path; tar.zst archives add assets and an integrity manifest.

## Precedence

Import decision: missing -> added; identical fingerprint -> duplicate; same creator with a strictly higher dotted version -> updated even in skip mode; else `skip` -> skipped, `overwrite` -> overwritten, `copy` -> renamed through the entity's allocator.
Identity creation: current UTC day code -> plain canonical name; import keeps an existing prefix or stamps the import day; copy allocates the next free slot; rename keeps the prefix and changes only the display.
JSON bundle: `format=chronicles-decree`, `version=1`, `kind`, `items`; every item is validated before any write.
Tar archive: `format=chronicles-decree`, `version=3`, `kind`, `name`, `files`; version 2 stays readable without the integrity list.
Shared folders: public `<data>/shared` and profile `<profile>/shared`; allowed extensions are `.json`, `.md`, `.txt`, `.zst`; uploads cap at 32 MiB.
Version rule: a bundle's `format`/`version` is its own; an entity's `created_by` plus dotted `version` is content revision only.

## Ownership

| Concern | Owner | Contract |
|---|---|---|
| Mode and decision | `library.ParseMode` / `Resolve` | skip, overwrite, copy; duplicate and upgrade win first |
| Action tally | `library.Tally` | added, updated, overwritten, renamed, skipped, duplicate |
| Date code | `identity.DateCode` / `Canonical` | base36((YY*366)+dayOfYear), UTC, 3 chars |
| Allocation | `identity.Allocate` | plain code, then `0-9`, `@`, `A-Z` |
| Fingerprint | `identity.Fingerprint` | canonical JSON digest on decoded values |
| Version check | `identity.CanUpgrade` | same creator plus strictly higher dotted version |
| JSON bundle | `jsonBundle` + share routes | items only; no assets or secrets |
| Archive | `bundle.Write` / `Read` / `Extract` | manifest plus validated file tree |
| Shared folders | shared routes plus `space` | two roots, same rules, isolated |

## Invariants

- `mode` applies per item or entity, never across a whole bundle.
- An identical fingerprint is `duplicate` regardless of mode and never allocates a slot; assets are excluded from the fingerprint.
- An upgrade requires the same non-empty `created_by` and a comparable strictly higher version; unknown versions never auto-upgrade.
- Copy allocation tries the bare code first, then the 37 slots in ASCII order; exhaustion is `apperr.ErrConflict` (`409`).
- A prefix-less import is stamped with the import day; an existing prefix is kept, so a re-import stays linked.
- Display names cannot start with a date-code prefix; the prefix is the storage key, and the UI renders `DisplayName`.
- JSON bundles carry entity content only; tar archives carry the entity folder with `characters/`, `images/`, and other assets.
- An archive holds one root folder per entity and `bundle.json`; mode is resolved per entity in the archive.
- Archive paths are relative, cleaned, and traversal-safe; symlinks and duplicate manifest entries are rejected.
- A version 3 manifest must match the archive file count, each size, and each SHA-256; version 2 archives are accepted without that list.
- Bundles never include secrets or connection credentials; chat bundles do not exist.
- Shared folders are file exchange only; exports and imports do not read or write them automatically.

## Interface

- `GET /export?kind=universe|character|promptbook|lorebook&name=`, `POST /import?mode=skip|overwrite|copy` with a JSON bundle.
- `GET /export/bundle?kind=universe|character&name=`, `POST /import/bundle?mode=...` with `application/zstd`.
- `GET`/`POST /shared`, `GET`/`DELETE /shared/{name}`, and the mirrored `/shared/private` routes.
- `GET /profile/defaults/catalog` and `POST /profile/defaults/import` for shipped universe/character folders.
- `library.ParseMode` / `Resolve` / `Tally`; `identity.DateCode` / `Allocate` / `EnsureCanonical` / `Fingerprint` / `CanUpgrade`.
- `bundle.Write` / `Read` / `Extract` / `ValidatePath`; `bundle.DefaultLimits` (4096 entries, 256 MiB total, 64 MiB per file).

## Failure modes

- Unknown mode -> validation error; a non-mode import decision -> conflict.
- Unsupported JSON `format` or version -> `400` before any item is applied.
- An item that fails during a JSON import -> `500` with `failed_item` and the partial tally; validation failures stop before writes.
- A malformed or unsafe archive -> `bundle.ErrInvalidArchive`; an unsupported archive version is named in the error.
- A version 3 archive with a missing, extra, or mismatched file -> integrity rejection.
- A prefix-like display name -> validation error; exhausted date slots -> `409`; a duplicate canonical name -> conflict.
- A failed gallery import for a new universe removes the new card; an update keeps the card and reports the gallery error.
- A shared upload with a disallowed extension -> `400`; a read of an unknown name -> `404`; an upload over 32 MiB -> `413`.
