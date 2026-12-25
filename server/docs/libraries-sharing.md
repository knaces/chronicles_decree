# Libraries, identity, and sharing

**Purpose.** Own reusable content entities (universes, characters, lorebooks, promptbook, quick replies), their stable identities and versions, and their import/export formats. Entity CRUD is a standard route -> manager -> storage pattern; the design focus is identity, validation, and shared import semantics.

## Entities

| Entity | Meaning | Notes |
|---|---|---|
| Universe card | Scope-agnostic instruction anchor: structural instruction sets (not insertion entries), post-instructions, scenarios (each with greetings/first messages and optional `image_style` bias), optional lorebook/regex/tags, cast rows, gallery, card extension definitions | Scenarios are selectable overlays; scenario scope removed (surfaces stay on lore/promptbook/instruction sets/card scopes); scenario switch rules in [chat.md](chat.md); greetings belong to scenarios; `image_style` layered bias in [images-media.md](images-media.md); cast rows seed new-chat party roster; `party_example` dropped (profile `prompting.party.example` owns party example); cards never embed promptbook refs (refs live in profile/chat config); extension data lives per chat in [extensions.md](extensions.md) |
| Character sheet | Reusable character entity: description, notes, extra entries, personality/example text, persona flag, tags, gallery | Description/notes/extra entries use the shared insertion spec ([prompting-lore.md](prompting-lore.md)): description enabled/every-turn/chat+active party; notes transient/fuzzy `{{self}}`/chat-only; extra entries same lore pipeline; personality/example party-generation-only; `SheetData.Config` removed; G5 character home |
| Lorebook | Named collection of entries with a home (chat, universe, user, character); natively supported across scopes | Chat books are entity-owned; copy-to-user + export is planned (D-121); starred notes are pins over chat G1 entries plus a quick-create tail scratchpad entry (transient ignore-budget every-turn; promotable; no second content store; dangling pins `missing` remove-only) |
| Promptbook entry | Named prompt supplement with placement, text, scope set | Referenced from profile/chat settings, never from cards |
| Quick reply | Named snippet with a unique `/` shortcut; ordering | Reserved command shortcuts rejected |
| Bundle | Portable archive of entities with format/version/kind/items; `chat` is an export-only archive kind | Excludes secrets and credentials |

All entities carry `created_by`, a dotted content `version`, tags, timestamps, and a canonical name built by one identity manager (`<datecode>[<slot>]_<display>`). Universe/character/lorebook inputs accept optional `created_date` (`YYYY-MM-DD`, UTC, 2000-2099): create absent stamps today, provided stamps that date's code; update provided recomputes the code (a date matching the stored code keeps it, duplicate slot included), absent keeps the stored code; outputs expose derived `created_date` decoded from the canonical code; references stay by id. A leading token is a date code only when it decodes to a real date and, if all letters, that date is not in the future, so `SCP_` or `THE_` stay part of a name. User-typed and SillyTavern names are never stripped: create rejects a typed name that starts with a code, update strips only an echo of the entity's own code, and SillyTavern names are stamped whole. Copies and imports keep or stamp prefixes by rule; an incoming name with no code and no `created_date` matches existing entities by display name (exact canonical, else identical content, else same creator, else oldest; a different known creator matches only on the exact canonical name), compared under the stored code; version upgrade requires the same creator and a strictly higher version.

## CRUD and import pattern

- Standard CRUD: route validates -> owning manager applies rules -> storage transaction -> notify after commit; conditional updates use the entity's token; delete checks references and cascades explicitly.
- Lorebook entry order: `POST /lorebooks/{id}/entries/reorder` takes `{expected_revision, entry_ids}` as a complete permutation of the book's entry ids with book-revision CAS and returns `{entries}` in the new order; unknown/duplicate/incomplete ids reject validation.
- **Duplicate:** `POST /{universes|characters|lorebooks|promptbook|quick-replies}/{id}/duplicate` (no body) returns the new entity in the create response shape. The catalog duplicates universe, character, lorebook (with entries), and promptbook through the export item, the identity copy slot, and the owning manager in one transaction; galleries copy under new asset ids (the media manager replaces any imported asset id another entity holds). Content, creator, version, and tags carry over; the display name is unchanged. Quick replies duplicate in their own manager and drop the unique shortcut.
- **One import decision contract** for every entity kind and importer: validate every item first, then classify (missing -> add; identical fingerprint -> duplicate; same creator with newer version -> update even in skip mode; otherwise skip/overwrite/copy). Writes are atomic per request: a runtime failure rolls back or reports that nothing was applied.
- Identity allocation, fingerprinting, and version comparison live in the identity manager only. Importers produce entity shapes and delegate decisions/writes to the owning managers.
- Bundle formats: JSON bundle (`format`, `version`, `kind`, `items`) for universe/character/promptbook/lorebook/quick_reply/connection; tar.zst (universe/character) with a manifest (per-file size + SHA-256, one root folder per entity, traversal/symlink/duplicate checks, entry/size limits). Shared drop folders hold `.json/.md/.txt/.zst` files with size caps; no automatic import/export from drop folders. Exchange is explicit: any account uploads (`PUT /shared-files/{name}`, raw body), exports an entity into a folder (`POST /shared-files/export`, `json` or `archive`), or imports a `.json` bundle or `.zst` archive (`POST /shared-files/{name}/import`) through the import decision contract. A write is complete or absent and conflicts with an existing name unless `overwrite` is set; overwriting in the public folder requires admin. There is no delete route. Shared names are single safe segments rejecting Windows ADS colons, trailing dots/spaces, control chars, and reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1-9`, `LPT1-9`, even with extensions); roots and entries reject symlinks, reads verify root containment and use handle-based Lstat-open comparison, and shared file HTTP responses are private/no-store.
- **Shared filenames (D-107):** every export sends `<kind>_<name slug>.json|.tar.zst` as the attachment name; the slug is derived from the entity name only, at most 80 characters.
- **Quick-reply bundles:** one item carries name, text, shortcut, category, creator, version, and tags; import follows the shared decision contract. A shortcut another entry holds is left off and listed in `unresolved`.
- **Connection bundles:** one item carries the connection and its API row; rules in [providers.md](providers.md).
- **Chat bundle (D-038):** `GET /bundles/archive/chat/{id}` returns a tar.zst with `chat_<slug>/chat.json`: chat registry row, settings, committed rows with variants, chat lorebooks, starred notes, party, and extension records. Connection references are dropped. Images and referenced library entities are not embedded, and chat bundles are not importable.
- **Chat lorebooks (D-121):** `GET /chats/{id}/lorebooks/{bookID}/export` returns a lorebook JSON bundle; `POST .../copy` adds it to the user library through the import decision contract in copy mode (collision renames, identical content reports duplicate). The chat book, its attachment, and starred notes are unchanged.
- **SillyTavern import (D-106):** raw PNG/JSON upload (<= 16 MiB, stdlib PNG text-chunk parser preferring `ccv3` then `chara`) to `POST /library/sillytavern/preview` (read-only) and `POST /library/sillytavern/import` (same bytes, atomic `runImport`, query `mode`/`lorebook`/`name`). A PNG card becomes the new universe's gallery image; update/overwrite keeps the existing gallery, and a missing media manager or an image over the gallery size cap only warns. V1/V2/V3 character cards map to universe cards: description+personality -> `character` instruction set (required/default), `system_prompt`/`post_history_instructions` -> instruction/post sets, `scenario` -> `default` scenario carrying greetings (`first_mes`, `alternate_greetings`, `group_only_greetings`), `mes_example` -> example (`<START>` markers become dividers), `extensions.depth_prompt` -> `character_note` post set (other extensions warned), `creator_notes` -> note, creator/version/tags mapped with invalid-version fallback + warnings. `character_book` maps to embedded universe lore entries or a user lorebook (`lorebook=embedded|user|none`, default embedded); standalone world-info JSON maps to a user lorebook. Entries map to strict `lore.Spec`: primary keys -> keyword list (non-constant; empty-key entries skipped + warned; `/pattern/flags` regex keys are skipped + warned, and an entry left without a key imports disabled), `constant` -> always-on, enabled/disable, `ignore_budget`, probability (clamped + warned; below 100 maps to `probability_gate`, 0 imports disabled + warned), cooldown (messages -> turns, two to a turn, rounded up), stable insertion order -> explicit position; ignored ST knobs (`secondary_keys`/selective, recursion, sticky/delay, case/regex/match-word flags, grouping/scoring, position) produce deduped warnings; `unresolved` stays empty. Macros map on import: `{{char}}` (any case) -> `{{self}}` in instructions, scenario, example, and embedded lore, `{{universe}}` in greetings and user lorebook text, and the card name in user lorebook keywords; legacy `<USER>`/`<BOT>`/`<CHAR>` map like `{{user}}`/`{{char}}`; `{{original}}` is removed; native macro names are normalized; other macros stay literal with a warning, and a keyword holding one is dropped. Preview reports prepared canonical names and existing decision actions; apply returns tally/results (index 0 main entity, index 1 user lorebook).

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
- Card `cast` seeds the new-chat party roster; cast rows optionally carry `character_id` to link a library character sheet, while rows without one seed name-only roster members in card order (no library sheet is created; an unresolvable ref fails chat creation); scenarios carry no scope field/resolver; `party_example` and `SheetData.Config` are dropped.
- Entity deletes remove owned media/assets and scoped rows.

## Failure modes

- Duplicate or collision on name -> decision contract picks duplicate/update/copy/skip.
- Delete with inbound references -> 409 conflict with `references` naming profile/card/chat refs; nothing deleted.
- Corrupt archive or manifest -> rejected before extraction/admission; limits enforced.
- Runtime failure mid-import -> rollback or explicit nothing-applied result naming the failing item.
- Missing reference or secret -> import proceeds with a reported unresolved reference (no silent default).

## Future hooks

- **D-164/D-165** universe favorites/tags/sorts: server-side list query parameters and one favorite/tag ownership model (no parallel tag systems).
