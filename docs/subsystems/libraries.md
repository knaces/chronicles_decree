# Libraries

## Status

current

## Scope

Universe cards, character sheets, lorebook homes, promptbook entries, quick replies, and entity image galleries.
Import modes, identity naming, bundles, and shared folders are [libraries-sharing.md](libraries-sharing.md); how entries are evaluated at generation time is [prompting-lore.md](prompting-lore.md).

## Owners

`universe` (cards, local cast, card images), `character` (sheets, templates, galleries), `lorebookmgr` (book homes and CRUD), `promptbook` (instruction supplements), `quickreplies` (composer snippets), `refs` (name-reference normalization), `imageasset` (gallery shape), `entitymedia` (media index). React editors: `webui/app-react/src/library/collections/{universes,characters,promptbook,lorebook}` (one library workspace each, [ui-editor.md](ui-editor.md)) and `src/settings/collections/{quick-replies,regex,connections}` (profile-side editors), all reading/writing through `src/api/entities.ts`.

## Overview

A universe card is the shared world and instruction anchor; scenario overlays carry greetings, and the same card shape scales from a single NPC or event to a macro world; the local cast imports character cards.
A character sheet is a specialized lorebook: description and notes are content plus trigger fields, while personality and example are party-generation text.
Chat party membership is per chat; the library only owns definitions.

## Precedence

Universe save: validate display name -> stamp or keep the date-code prefix -> reject duplicate instruction, post-instruction, and scenario names -> normalize card scopes, lorebook entries, and gallery.
Universe load: profile row is the card; `universe_character` rows are the local cast; `defaults/universe` is an import-only catalog, and `source` is provenance, not a live overlay.
Scenario selection is one active name per chat; a scenario may override `image_style`; required instruction sets stay enabled, and stored toggles for them are clamped away.
Lorebook resolution: chat book -> universe card map -> attached user books; chat and universe books are automatic, user books attach by reference.
Promptbook: `instruction` enters the static block after card instructions and before the scenario; `post` enters the volatile tail after card/scenario posts and before the action writer; scope selects user, party, or universe for both placements.
Entity gallery: an omitted `images` field keeps the stored gallery; an explicit empty list clears it; the first asset is the primary.

## Ownership

| Concern | Owner | Contract |
|---|---|---|
| Universe card | `universe.Manager` | profile row plus card JSON; scenario overlay and local cast live in side rows |
| Character sheet | `character.Manager` | one shape for personas and NPCs; shared entry normalizers; unique canonical name |
| Lorebook homes | `lorebookmgr.home` | user, universe, and chat adapters over one CRUD surface |
| Promptbook entry | `promptbook.Manager` | placement and scope validated on write |
| Quick reply | `quickreplies.Manager` | name/text required, shortcut normalized and unique |
| Gallery shape | `imageasset.Asset` | file, tags, note; tags capped and deduped |
| Media index | `entitymedia.Manager` | profile `media` rows plus files on disk |

## Invariants

- Universe cards live in `profile.db`; deleting one removes its local cast and gallery, and `universe_character` is the only cascading cross-tier reference.
- A card repository stores no character or image arrays; those are projected from rows and the media index.
- Instruction and post-instruction names share one namespace with scenario names; each set carries `default_toggle`, `required`, and a `scope` (empty = all), and a required set cannot be disabled by a chat toggle.
- A scenario is greeting-bearing; switching scenarios appends or reseeds rather than rewriting story turns (owner: [chat.md](chat.md)).
- Character `description` defaults to enabled, every turn, chat plus active party; `notes` defaults to transient, fuzzy `{{self}}` keyword, chat only.
- Character `personality` and `example` feed party generation only; description, notes, and extra entries stay in the lore pipeline.
- Party membership is per chat with user row 0; a character card never carries party state.
- Lorebook anchors are `[G#,R#]`: G1 chat, G2 universe, G4 user, G5 character; there is no public G3 home.
- Chat and universe books are entity-owned; only user books export, so reusing one requires copying its entries to a user book.
- Promptbook entries are profile-private, name-referenced, and shared by reference; cards carry no promptbook refs, and dangling references are skipped rather than breaking the block.
- A promptbook scope filters both placements in the Scroll engine; a `post` block is never part of the cached prefix and `splitUniversePayload` excludes it.
- Quick-reply shortcuts auto-prefix `/`, lowercase, reject spaces, stay unique case-insensitively, and reject reserved prompt commands.
- Galleries are indexed in the profile `media` table and stored under `<data>/media/<kind>/<owner>/<batch>/` with 1000 files per batch.
- An upload is capped at 8 MiB, sniffed to png/jpeg/webp/gif, given a generated name, and confined to its owner folder.

## Interface

- `GET /universes`, `POST /universes/reload`, `GET`/`PUT`/`DELETE /universes/{name}`, `POST /universes/{name}/copy`, `/rename`, and `POST`/`PUT`/`DELETE /universes/{name}/characters/{key}` (plus `/copy`).
- `GET`/`POST /characters`, `GET`/`PATCH`/`DELETE /characters/{id}`, `POST /characters/import`, `/characters/reload`, and the `/characters/{id}/images*` routes.
- `GET /lorebooks`; `GET`/`POST`/`PUT`/`DELETE /lorebook` and `/lorebook/entry`; `POST /lorebook/entry/compress/preview`.
- `GET /promptbook`, `GET`/`PUT`/`DELETE /promptbook/{name}`; `GET /quickreplies`, `GET`/`PUT`/`DELETE /quickreplies/{name}`, `POST /quickreplies/reorder`.
- `POST /universes/{name}/images`, `/images/generate`, `PUT /images/primary`, `GET`/`PATCH`/`DELETE /images/{file}`; the character routes mirror them.
- `universe.Manager` `Save` / `Delete` / `Copy` / `Rename` / `CreateCharacter` / `UpdateCharacter` / `CopyCharacter` / `DeleteCharacter`.
- `lorebookmgr.Manager` `Books` / `Book` / `PutBook` / `CreateBook` / `DeleteBook` / `ResolveChat`; `promptbook.Manager` `List` / `Find` / `Upsert` / `Resolve`.
- `imageasset.Normalize` / `Find` / `Add` / `Update` / `Delete` / `Promote`; `entitymedia.Manager` `Add` / `Update` / `Delete` / `Promote` / `Copy` / `Clear`.

## Failure modes

- Duplicate universe or character canonical name -> conflict with the conflicting creation date; a display name that looks like a prefix -> validation error.
- Missing universe, scenario, character, book, or entry -> `universe.ErrNotFound` or `storage.ErrNotFound`.
- Empty instruction text, duplicate names, or an invalid card lorebook/regex -> validation error; the stored card is unchanged.
- Deleting a universe clears its gallery first; a failed gallery delete leaves the card intact instead of an orphaned index.
- A malformed stored lorebook entry is skipped by the owning book; a broken card character row is logged and omitted.
- A promptbook reference that is missing or ambiguous is skipped, so the static block still builds.
- A quick-reply shortcut collision -> `409`; a reserved token or malformed shortcut -> validation error; reorder ignores unknown names and keeps unlisted entries.
- A gallery upload with a non-image type, empty body, or over 8 MiB -> validation error; an unsafe file name -> validation error.
