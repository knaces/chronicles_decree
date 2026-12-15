# Libraries, identity, and sharing

**Purpose.** Own reusable content entities (universes, characters, lorebooks, promptbook, quick replies), their stable identities and versions, and their import/export formats. Entity CRUD is a standard route -> manager -> storage pattern; the design focus is identity, validation, and shared import semantics.

## Entities

| Entity | Meaning | Notes |
|---|---|---|
| Universe card | Scope-agnostic instruction anchor: instructions, post-instructions, scenarios (each with greetings/first messages), optional lorebook/regex/tags, cast rows, gallery, card extension definitions | Scenarios are selectable overlays; greetings belong to scenarios; cards never embed promptbook refs (refs live in profile/chat config); extension data lives per chat in [extensions.md](extensions.md) |
| Character sheet | Specialized lorebook-like sheet: description, notes, extra entries, party profile/example text, tags, gallery | Entries synthesize into lore entries with the character home |
| Lorebook | Named collection of entries with a home (chat, universe, user, character); natively supported across scopes | Chat books are entity-owned; copy-to-user + export is planned (D-121); starred entries give a chat quick-note view over transient ignore-budget entries (author-note equivalent) |
| Promptbook entry | Named prompt supplement with placement, text, scope set | Referenced from profile/chat settings, never from cards |
| Quick reply | Named snippet with a unique `/` shortcut; ordering | Reserved command shortcuts rejected |
| Bundle | Portable archive of entities with format/version/kind/items | Excludes secrets and credentials |

All entities carry `created_by`, a dotted content `version`, tags, timestamps, and a canonical name built by one identity manager (`<datecode>[<slot>]_<display>`). Display names never start with a date code; copies and imports keep or stamp prefixes by rule; version upgrade requires the same creator and a strictly higher version.

## CRUD and import pattern

- Standard CRUD: route validates -> owning manager applies rules -> storage transaction -> notify after commit; conditional updates use the entity's token; delete checks references and cascades explicitly.
- **One import decision contract** for every entity kind and importer: validate every item first, then classify (missing -> add; identical fingerprint -> duplicate; same creator with newer version -> update even in skip mode; otherwise skip/overwrite/copy). Writes are atomic per request: a runtime failure rolls back or reports that nothing was applied.
- Identity allocation, fingerprinting, and version comparison live in the identity manager only. Importers produce entity shapes and delegate decisions/writes to the owning managers.
- Bundle formats: JSON bundle (`format`, `version`, `kind`, `items`) for universe/character/promptbook/lorebook; tar.zst (universe/character) with a manifest (per-file size + SHA-256, one root folder per entity, traversal/symlink/duplicate checks, entry/size limits). Shared drop folders hold `.json/.md/.txt/.zst` files with size caps; no automatic import/export from drop folders.

## Ownership

| Concern | Owner | Rule |
|---|---|---|
| Identity, versioning, fingerprints | identity manager | single implementation |
| Per-entity managers (universe, character, lorebook, promptbook, quick reply) | each entity | sole writer of its tables; own validation |
| Import decision and transactional apply | library manager | one contract for all kinds and importers |
| Bundles/archives, shared folders | bundle/sharing manager | format validation, limits, no secrets |
| Entity media/gallery | entity-media manager | asset normalization, entity-owned collection |

## Invariants

- All items validated before any write; no partial import on failure; unknown fields rejected.
- Bundles never carry secrets or credentials; imports report unresolved references.
- Identity names/versions follow the identity manager contract; no manager invents names or bumps versions.
- Card content carries no promptbook refs; promptbook references live in profile/chat settings.
- Entity deletes remove owned media/assets and scoped rows.

## Failure modes

- Duplicate or collision on name -> decision contract picks duplicate/update/copy/skip.
- Corrupt archive or manifest -> rejected before extraction/admission; limits enforced.
- Runtime failure mid-import -> rollback or explicit nothing-applied result naming the failing item.
- Missing reference or secret -> import proceeds with a reported unresolved reference (no silent default).

## Future hooks

- **D-106 SillyTavern import:** PNG tEXt/JSON V2/V3 card parser mapping to universe/scenario/greeting/lore shapes with a review step; fits the same decision contract.
- **D-038** chat sharing bundle (`chat_<Name>.tar.zst`); **D-107** deterministic shared filenames.
- **D-121** copy chat lorebook to a user book (G1 -> G4 remap) and export through the bundle/shared seam.
- **D-164/D-165** universe favorites/tags/sorts: server-side list query parameters and one favorite/tag ownership model (no parallel tag systems).
- **D-141** connection export/import reuses the identity/decision contract with secret references only.

## Dropped legacy

- Folder-era universe/character storage, JSON fallbacks, legacy image arrays and migration helpers; dead override tables; partial-write imports; multiple identity/version implementations; promptbook-ref drift between docs and code; legacy asset directory layouts.
