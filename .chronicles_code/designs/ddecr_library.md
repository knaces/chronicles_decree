---
id: ddecr_library
kind: design
---
# Cards, libraries, sharing and guided creation

## Libraries, identity, and sharing <!-- id: ddecr_library.1 -->

**Purpose.** Own reusable content entities (universes, characters, lorebooks, promptbook, quick replies), their stable identities and versions, and their import/export formats. Entity CRUD is a standard route -> manager -> storage pattern; the design focus is identity, validation, and shared import semantics.

refs: server/internal/bundle/, server/internal/character/, server/internal/library/, server/internal/profilefile/, server/internal/sharing/, server/internal/sillytavern/, server/internal/universe/

### Entities <!-- id: ddecr_library.2 -->

| Entity | Meaning | Notes |
|---|---|---|
| Universe card | Scope-agnostic instruction anchor: structural instruction sets (not insertion entries), post-instructions, scenarios (each with greetings/first messages and optional `image_style` bias and `cover` picture), optional lorebook/regex/tags, bundled characters, gallery, card extension definitions, `voice` for speech (ddecr_media.46) | Scenarios are selectable overlays; scenario scope removed (surfaces stay on lore/promptbook/instruction sets/card scopes); scenario switch rules in chat.md (ddecr_chat.1); greetings belong to scenarios; `image_style` layered bias in images-media.md (ddecr_media.1); what a new chat takes from it: below (ddecr_library.3); `party_example` dropped (profile `prompting.party.example` owns party example); cards never embed promptbook refs (refs live in profile/chat config); extension data lives per chat in [extensions.md](../../server/docs/extensions.md); a chat holds the name of its scenario, so `PUT /universes/{id}` takes `renamed_scenarios` (stored name to new name) beside the card and the server renames it in the chats that play it (`space/universe_update.go`): the link is the app's concern and the card holds no id for it |
| Character sheet | Reusable character entity: description, a lorebook of its own (`entries`), appearance/personality/example text, a one-line `note` for people (Creator's notes, never in a prompt), persona flag, tags, gallery, `voice` for speech (ddecr_media.46) | Description and `entries` use the shared insertion spec (prompting-lore.md (ddecr_prompting.39)): description enabled/every-turn/chat+active party; `entries` like those of any lorebook; appearance/personality join with the description and are sent again for party generation, appearance also for pictures; example is party generation only (prompting-lore.md (ddecr_prompting.39)); `SheetData.Config` removed; G5 character home |
| Lorebook | Named collection of entries with a home (chat, universe, user, character) and a `note` for people (Creator's notes; a SillyTavern lorebook's `description` becomes it); natively supported across scopes | A chat has one lorebook of its own, which can be exported or copied to the user library; Starred lists its starred entries (lore (ddecr_prompting.49)) |
| Promptbook entry | Named prompt supplement with placement, text, scope set, and a `note` for people | Referenced from profile/chat settings, never from cards |
| Quick reply | Named snippet with a unique `/` shortcut; ordering; `scope`: `narrative` or `free-form`, empty for every chat (chat styles (ddecr_party.15)) | Reserved command shortcuts rejected |
| Bundle | Portable archive of entities with format/version/kind/items; `chat` is an export-only archive kind | Excludes secrets and credentials |

All entities carry `created_by`, a dotted content `version`, tags, timestamps, and a canonical name built by one identity manager (`<datecode>[<slot>]_<display>`). Universe/character/lorebook inputs accept optional `created_date` (`YYYY-MM-DD`, UTC, 2000-2099): create absent stamps today, provided stamps that date's code; update provided recomputes the code (a date matching the stored code keeps it, duplicate slot included), absent keeps the stored code; outputs expose derived `created_date` decoded from the canonical code; references stay by id. A leading token is a date code only when it decodes to a real date and, if all letters, that date is not in the future, so `SCP_` or `THE_` stay part of a name. User-typed and SillyTavern names are never stripped: create rejects a typed name that starts with a code, update strips only an echo of the entity's own code, and SillyTavern names are stamped whole. Copies and imports keep or stamp prefixes by rule; an incoming name with no code and no `created_date` matches existing entities by display name (exact canonical, else identical content, else same creator, else oldest; a different known creator matches only on the exact canonical name), compared under the stored code.

refs: server/internal/space/universe_update.go

### Characters and lorebook of a universe <!-- id: ddecr_library.3 -->

- **Card fields** (`data`): `characters` (list), `lorebook` (list), `characters_default_on` and `lorebook_default_off` (what the new-chat switches start from; absent = characters off, lorebook on).
- **A bundled character is a character sheet plus a `key`:** `{key, name, persona?, created_by?, created_date?, version?, tags?, data}`, with the type and validation of a library character. It is content of the card, not a reference: the card stays whole when library characters change. `key` (`[a-z0-9][a-z0-9_-]{0,63}`) is unique in the card and stays when the character is renamed; names are unique too. A character without `created_date` gets its date code when it is copied into the library.
- **Pictures** are gallery assets of the universe under the entity id `<universe id>.<key>`. They go with the character or the card, follow a duplicate, and travel in the universe archive; a JSON bundle has none.
- **Use:** bundled characters never reach a prompt by themselves. `POST /universes/{id}/characters/add` `{keys}` copies them, with pictures, into the library through the import decision contract in copy mode, reuses a library character with identical content, and answers in key order. A library character that differs is never changed, even by a newer version, because the user may have edited it; the bundled one arrives as a renamed copy. The party takes the library ids like any other (party.md (ddecr_party.1)); chat creation does the same in one step (chat.md (ddecr_chat.1)).

### CRUD and import pattern <!-- id: ddecr_library.4 -->

- Standard CRUD: route validates -> owning manager applies rules -> storage transaction -> notify after commit; conditional updates use the entity's token; delete checks references and cascades explicitly.
- Lorebook entry order: `POST /lorebooks/{id}/entries/reorder` takes `{expected_revision, entry_ids}` as a complete permutation of the book's entry ids with book-revision CAS and returns `{entries}` in the new order; unknown/duplicate/incomplete ids reject validation.
- **Lorebook size:** a universe read carries the size of the card's own lorebook as `lorebook_size` (absent without entries). library and chat lorebook reads carry `size`: entries and tokens in all, of the entries without a trigger, and of the `ignore_budget` entries (both groups leave out entries that are switched off). Entry create, update and delete answer with the book's new `size`, so a client never counts a book. Tokens are of the entry text with the default tokenizer, whatever connection a chat uses. `lore.Sizer` remembers the count of each distinct entry in memory; while the tokenizer table is not loaded it estimates from the text length instead of making the request wait. Sizes inform only: nothing stored, compared or put in a prompt depends on them.
- **Favorites and list queries:** `PUT /{universes|characters|lorebooks|promptbook}/{id}/favorite` `{favorite}` marks one entity. The mark is per profile and is not content: no version, revision, fingerprint, bundle, or duplicate carries it, and it goes with the entity. Those four list routes take `favorite=true`, `tag=` (repeatable, all must match, case-insensitive; entity tags are the only tag system), `sort=name|created|updated|favorite` (`favorite` lists favorites first, then by name), and `order=asc|desc`, and return `favorite_ids` for the listed favorites.
- **Duplicate:** `POST /{universes|characters|lorebooks|promptbook|quick-replies}/{id}/duplicate` (no body) returns the new entity in the create response shape. The catalog duplicates universe, character, lorebook (with entries), and promptbook through the export item, the identity copy slot, and the owning manager in one transaction; galleries copy under new asset ids (the media manager replaces any imported asset id another entity holds). Content, creator, version, and tags carry over; the display name is unchanged. Quick replies duplicate in their own manager and drop the unique shortcut.
- **One import decision contract** for every entity kind and importer: validate every item first, then classify (missing -> add; identical fingerprint -> duplicate; otherwise skip/overwrite/copy, as chosen). A version number decides nothing, because the user may have edited what is there. One exception: skip updates an entity that is still as it came in when the new version comes from the same source (ddecr_library.6), because nothing of the user is lost. Writes are atomic per request: a runtime failure rolls back or reports that nothing was applied.
- Identity allocation, fingerprinting, and version comparison live in the identity manager only. Importers produce entity shapes and delegate decisions/writes to the owning managers.
- Bundle formats: JSON bundle (`format`, `version`, `kind`, `items`) for universe/character/promptbook/lorebook/quick_reply/connection; zip archive for universe/character/chat (below). Shared drop folders hold `.json/.md/.txt/.zip` files with size caps; no automatic import/export from drop folders. Exchange is explicit: any account uploads (`PUT /shared-files/{name}`, raw body), exports an entity into a folder (`POST /shared-files/export`, `json` or `archive`), or imports a `.json` bundle or `.zip` archive (`POST /shared-files/{name}/import`) through the import decision contract. A write is complete or absent and conflicts with an existing name unless `overwrite` is set; overwriting in the public folder requires admin. `DELETE /shared-files/{name}` removes a file; in the public folder that requires admin too. Shared names are single safe segments rejecting Windows ADS colons, trailing dots/spaces, control chars, and reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1-9`, `LPT1-9`, even with extensions); roots and entries reject symlinks, reads verify root containment and use handle-based Lstat-open comparison, and shared file HTTP responses are private/no-store. A bundle file may hold comments and `<<< >>>` text ([card-format](../../server/docs/card-format.md)): `POST /bundles/import` takes it as `text`, and shared `.json` files are read the same way.
- **Archive** (`internal/bundle`, `.zip`): the JSON bundle with one item, `<kind>.json`, next to its pictures in `media/` (and its tracks (ddecr_media.43), when asked for); those of a bundled character are in `characters/<key>/media/`, for the characters the exported card has. One file shares a card whole, and any zip tool can open, change and make it ([card-pictures](../../server/docs/card-pictures.md)).
  - `media/manifest.json` lists the pictures in gallery order: `file`, `short_id`, `tags`, `note`, `made`, and the app's own `id`. It is optional, and so is an entry in it: a picture without one takes tags and id from its file name.
  - Reading is lenient about wrapping: one folder around everything, comments in the JSON, `.txt` and `.md` files at the top, and files that systems leave behind. It refuses unsafe or repeated paths, links, a second card, and anything over 4096 files, 64 MiB for one file, or 256 MiB unpacked. An export over these limits is refused too.
  - Pictures of an archive pass the same checks as an upload (images-media (ddecr_media.1)).
  - Pictures replace those of a gallery only when an overwrite was asked for. Otherwise, for an identical card (`updated` then) as for one that updates itself from its source, they fill an empty gallery and leave one with pictures alone: the user may have added some. A shipped card (ddecr_storage.20) never replaces pictures.
- **Shared filenames:** every export sends `<kind>_<name slug>.json|.zip` as the attachment name; the slug is derived from the entity name only, at most 80 characters.
- **Quick-reply bundles:** one item carries name, text, shortcut, category, scope, creator, version, and tags; import follows the shared decision contract. A shortcut another entry holds is left off and listed in `unresolved`.
- **Connection bundles:** one item carries the connection and its API row; rules in providers.md (ddecr_providers.1).
- **Chat bundle:** `GET /bundles/archive/chat/{id}` returns an archive with `chat.json`: chat registry row, settings, committed rows with variants, chat lorebooks, starred entries, party, and extension records. Rows keep their stage, summary, and compressed text. Connection references are dropped, and the imported chat takes the profile's defaults for them; referenced library entities are not embedded. The chat's pictures, those that left the story too, and its own tracks are in `media/` unless the export leaves them out (archives (ddecr_media.43)); `pictures` or `tracks` is then null, and overwriting a chat keeps its own. A kept picture whose message is gone leaves the story. The archive import always adds a new chat, whatever the `mode`: rows, lorebooks, entries, and notes get new ids, party member ids stay because rows name their speaker by them, and card, scenario, promptbook, lorebook, character, or note references this profile does not have are dropped and listed in `unresolved`. A file that fails any check adds nothing.
- **Lorebook of a chat:** `GET /chats/{id}/lorebook/export` returns a lorebook JSON bundle; `POST .../copy` adds it to the user library through the import decision contract in copy mode (collision renames, identical content reports duplicate). The chat keeps its lorebook and stars. A library lorebook a chat uses cannot be deleted, and importing or resetting one keeps the ids of entries with the same name, so the changes of a chat stay with them.
- **SillyTavern import:** raw PNG/JSON upload (<= 16 MiB, stdlib PNG text-chunk parser preferring `ccv3` then `chara`) to `POST /library/sillytavern/preview` (read-only) and `POST /library/sillytavern/import` (same bytes, atomic `runImport`, query `mode`/`lorebook`/`name`). A PNG card becomes the new universe's gallery image; update/overwrite keeps a gallery that has pictures, and a missing media manager or an image over the gallery size cap only warns. V1/V2/V3 character cards map to universe cards: description+personality -> `character` instruction set (required/default), `system_prompt`/`post_history_instructions` -> instruction/post sets, `scenario` -> `default` scenario carrying greetings (`first_mes`, `alternate_greetings`, `group_only_greetings`), `mes_example` -> example (`<START>` markers become dividers), `extensions.depth_prompt` -> `character_note` post set (other extensions warned), `creator_notes` -> note, creator/version/tags mapped with invalid-version fallback + warnings. `character_book` maps to embedded universe lore entries or a user lorebook (`lorebook=embedded|user|none`, default embedded); standalone world-info JSON maps to a user lorebook. Entries map to strict `lore.Spec`: primary keys -> keyword list (non-constant; empty-key entries skipped + warned; `/pattern/flags` regex keys are skipped + warned, and an entry left without a key imports disabled), `constant` -> always-on, enabled/disable, `ignore_budget`, probability (clamped + warned; below 100 maps to `probability_gate`, 0 imports disabled + warned), sticky and cooldown (messages -> turns, two to a turn, rounded up; on an entry without a chance they are kept, not used, with a warning), stable insertion order -> explicit position; each entry that loses an active second keyword list (`secondary_keys` with `selective`) is named in a warning; ignored ST knobs (recursion, delay, case/regex/match-word flags, grouping/scoring, position) produce deduped warnings; `unresolved` stays empty. Macros map on import: `{{char}}` (any case) -> `{{self}}` in instructions, scenario, example, and embedded lore, `{{universe}}` in greetings and user lorebook text, and the card name in user lorebook keywords; legacy `<USER>`/`<BOT>`/`<CHAR>` map like `{{user}}`/`{{char}}`; `{{original}}` is removed; native macro names are normalized; other macros stay literal with a warning, and a keyword holding one is dropped. Preview reports prepared canonical names and existing decision actions; apply returns tally/results (index 0 main entity, index 1 user lorebook).

refs: server/internal/bundle/, server/internal/media/

### Profile file <!-- id: ddecr_library.5 -->

One `.zip` with chosen parts of a profile, to move to another installation, to keep a copy, or to take over only the settings. Owner: `internal/profilefile`; it writes no entity itself and goes through the export and import of the owning managers.

- **Parts:** `settings` (profile config and the UI rows in namespaces that end in `.prefs`), `connections`, `keys`, `library` (universes, characters, lorebooks, promptbook, quick replies, with their favorite marks), `chats`, `pictures` (galleries of the library, with the tracks of universes, and pictures of the chats), `music` (the user's own tracks (ddecr_media.38)). `keys` needs `connections`; `pictures` alone is not a choice.
- **Layout:** `profile.json` names format, version, date, app version and every entry. Each entry is an ordinary export file in `library/`, `chats/` or `connections/`, or a sound file in `music/` whose tags are in `profile.json`, so one card can be taken out by hand and imported on its own. Settings are in `settings.json`, keys in `keys.json`. A chat here keeps its connections and dates, which a chat exported alone does not.
- **Chats that cannot be read** (storage (ddecr_storage.1)) do not stop an export. The answer names them with the reason in the header `X-Left-Out` (percent-encoded JSON `{count, chats: [{name, reason}]}`, at most 10 by name).
- **Keys** are readable in the file. They are in it only when the request names them and carries the account password (none is asked where the account has none), only those an exported connection uses, and the audit log records it. Sign-ins to another service never go into a file or come out of one.
- **Import** takes any of the parts the file holds, whichever were exported together. `mode` decides about what is there already: `skip`, `overwrite`, or `copy`. A chat counts as the same one by id, or by creation date and name. Settings have no mode: they replace the ones here. The permission to load pictures from the internet stays as it is here, for new chats and in each imported chat. An entry that fails is reported and the rest goes on; the import as a whole is not one transaction.
- **References** between entries follow the new ids. A reference to something that did not come along goes to the entity here with the same id, else the same name and kind. What is found nowhere is left out and named in `unresolved`; a setting then keeps the value it has here.
- **Size:** the file is written to disk on the way in and out and read entry by entry, so a large profile does not have to fit in memory. An upload may have 8 GiB, whatever `http.max_body_bytes` says.
- `POST /profile/import/preview` reads what a file holds and changes nothing. The client sends the file again for the import; the server keeps none.

A backup (storage (ddecr_storage.1)) is a different thing: it is the admin's, holds the databases of every account, and is restored as a whole.

refs: server/internal/library/, server/internal/music/, server/internal/profilefile/

### Sources <!-- id: ddecr_library.6 -->

- The library remembers where a universe, character, lorebook or promptbook entry came from (`entity_source`, profile migration 23): `shipped` (its template), `file` (the file name the importer was given), `link` (the address), or `universe` (a bundled character added to the library). Without a row it was made here; so was a duplicate, a guided add, and an import that gave no file name. Quick replies have none.
- The source belongs to the library, not to the content: no export, revision, or fingerprint carries it, and it goes with the entity.
- The row holds the fingerprint of the entity as it came in and, except for a shipped one, that content as an export item. `GET /library/sources/{kind}/{id}` compares: `edited` (differs from what came in), `newer` (the app ships another version), `resettable`. The former default surfaces of a description (profile migration 29) are no other version.
- `POST /library/sources/{kind}/{id}/reset` `{expected_revision}` puts the content back: what came in, or the template as it ships now. Name, tags and metadata go back with it; id, created date, and gallery stay. A shipped card that no longer ships has nothing to go back to.
- **Links:** `POST /library/links/import` `{url, mode}` downloads a card file and imports it like an uploaded one: JSON bundle, archive, or SillyTavern PNG/JSON, told apart by the bytes. Only library kinds that have a source are taken, so no connection or chat arrives this way. `.../check` downloads the link again and answers `newer` when its content differs from what came in; `.../update` `{expected_revision}` takes it, except its pictures. From a file with several entries it takes the one of the same kind and name. Nothing is fetched unless the user asks, and the answer of a check is not stored.
- What a link answers is untrusted. The server fetches it through `webfetch`: http and https only, no credentials in the address, public addresses only (checked on the socket, so also after redirects and name changes), five redirects, 60 seconds, 256 MiB. There is no switch for local addresses, because a file on the own network can be imported as a file.
- An import that adds or overwrites records its source. An identical one records it only where none is known; a skipped one records nothing.

### Ownership <!-- id: ddecr_library.7 -->

| Concern | Owner | Rule |
|---|---|---|
| Identity, versioning, fingerprints | identity manager | single implementation |
| Per-entity managers (universe, character, lorebook, promptbook, quick reply) | each entity | sole writer of its tables; own validation |
| Favorites | catalog service | one `entity_favorite` table for every kind |
| Where an entity came from | catalog service | sole writer of `entity_source`; triggers drop rows with their entity |
| Import decision and transactional apply | library manager | one contract for all kinds and importers |
| Bundles/archives, shared folders | bundle/sharing manager | format validation, limits, no secrets |
| Entity media/gallery | entity-media manager | asset normalization, entity-owned collection |

### Invariants <!-- id: ddecr_library.8 -->

- All items validated before any write; no partial import on failure; unknown fields rejected.
- Bundles never carry secrets or credentials; imports report unresolved references.
- Identity names/versions follow the identity manager contract; no manager invents names or bumps versions.
- Card content carries no promptbook refs; promptbook references live in profile/chat settings.
- A universe holds its characters whole and never links to library characters; they reach a chat only as party members backed by library characters. Scenarios carry no scope field/resolver; `party_example` and `SheetData.Config` are dropped.
- Entity deletes remove owned media/assets and scoped rows.

### Failure modes <!-- id: ddecr_library.9 -->

- Duplicate or collision on name -> decision contract picks duplicate/update/copy/skip.
- Delete with inbound references -> 409 conflict with `references` naming profile/card/chat refs; nothing deleted.
- Corrupt archive or manifest -> rejected before extraction/admission; limits enforced.
- Runtime failure mid-import -> rollback or explicit nothing-applied result naming the failing item.
- Missing reference or secret -> import proceeds with a reported unresolved reference (no silent default).

## Guided generation <!-- id: ddecr_library.10 -->

**Purpose.** Generate structured content artifacts (universe, scenarios, greetings, character sheet, lorebook, one lore entry) from a short brief through a template + JSON schema contract. The model proposes, the server parses and validates, the host surface saves through the normal routes. No guided session lives on the server.

refs: server/internal/guided/, server/internal/jsonschema/

### Core concepts <!-- id: ddecr_library.11 -->

- **Scope kind:** registry-backed set (`universe | scenario | greeting | character | lorebook | lore_entry | document | music` shipped; new kinds register via `Registry().Register` with `KindSpec{Kind, Template, Schema, AllowedInputs, Validate}`). Each kind maps to an effective template, a JSON schema, and a parser/validator; generation holds no guided kind allowlist. Profile overrides validate through the same registry (all registered kinds, each with its allowed inputs).
- **Template:** shipped define `defaults/defines/guided_<kind>.jsonc` (`{kind, version, template, schema}`, strict shape) -> profile override `guided.<kind>.template`/`.schema` (empty = shipped; validated through the registry-backed override validator on profile patch) -> per-request override (never persists). Template grammar: single-pass `{{NAME}}` substitution over the context map (`{{SCHEMA}}` canonical effective schema JSON; a template without it gets the schema at the end of the system message, `{{CONTEXT}}` optional reference context; introduced values not re-expanded), at most one conditional `{{IF NAME}}...{{END}}`, exactly one `{{BRIEF}}` split marker; unresolved/unknown braces fail typed; runtime macros (`{{user}}`, `{{universe}}`, `{{self}}`, `{{party}}`, `{{allparty}}`, `{{allnotuser}}`, `{{firstnotuser}}`, `{{image_model}}`) pass through literally. Render splits at `{{BRIEF}}`: system = prefix, user = brief + suffix.
- **Style of chat (universe):** the define may hold `styles`, by chat type a `tag` and an `instruction`. A request with `style` (`story` or `party`) gets the instruction at the end of the system message, outside the template, so an override keeps it; the finished artifact gets the tag, and that of the other style is taken away. Without `style` nothing is added. The catalog lists the types in `styles`; an unknown one, or one for another kind, is refused (chat-styles.md (ddecr_party.15)).
- **Scope of an instruction:** an artifact may give its instructions a `scope` ([words](../../server/docs/card-format.md#narrator-and-party)). A missing one, or one the model got wrong, never fails the result: the instruction is then for everyone.
- **Small mistakes** are put right before validation, so a weaker model does not cost a retry: fields the schema does not have go, tags are lowercased and cut to six. Only what a record cannot do without is required: a name, and its own text (instructions, description, entries, greetings). An instruction arrives switched on.
- **What is asked for:** the fields of today's cards under their own names, except a character's `description`, which is plain text here. What is left out, and why, is the list in `fields_test.go`; the test fails when a card field is added, renamed or removed and no one decided about it here. Left out are the user's record keeping (author, version), what must fit other parts exactly (regex, stored data), voices, and tuning (triggers beyond keywords, priorities).
- **Schema:** non-empty JSON schema for the artifact. Prompt fit (the prompt within the connection's usable context; the output limit has no part, and one too large for the model's window is lowered per request) is checked with the same builder/tokenizer before any provider call; preview renders the same prompt without calling a provider.
- **Connection:** request `connection_id` -> profile `guided.connection_id` (validated on profile patch, scanned by connection delete guard) -> typed `not_configured` 400 when empty; non-chat connection -> 400 validation. Provider calls use the exported provider streaming seam (`OpenChat`/`ChatStream`).
- **Artifact:** validated result (or typed validation error) returned to the client; persistence only through normal library routes. JSON extraction supports balanced/fenced/JSONC blocks; raw output truncated and never trusted.

refs: server/internal/guided/fields_test.go

### Research (lorebook, lore entry) <!-- id: ddecr_library.12 -->

- **Scope:** kinds with `KindSpec.Research` (`research` in the catalog) accept `sources` `[{url?, title?, text}]` and `web_search` in preview and card payloads; other kinds refuse both. The user still reviews every entry before anything is saved.
- **Pages:** `POST /guided/page` reads one public page as plain text (`internal/webfetch`, limits in security.md (ddecr_access.15)) and stores nothing. The client shows the text, lets the user cut it, and sends it back as a source, so preview, fit check, retry, and generation use the same text and a job never fetches. A source without `url` is pasted text, for sites that refuse readers.
- **Provider search:** `web_search` sets the provider's own search field (`api.WebSearchProtocol`: OpenRouter server tool `openrouter:web_search`, NanoGPT `web_search`); a field already set in the connection's `extra_params` stays. Allowed only for `web_search_protocols` of the catalog. The provider runs and bills the searches; found text adds input tokens that the fit check cannot see.
- **Untrusted text:** sources are quoted in `<source>` marks ahead of the brief in the user message, never in the system message; marks inside the text are escaped. They are not template variables, so an override cannot drop them. The web search instruction is the app's own and goes at the end of the system message, because a provider may build its search query from the user message.
- **Pages used:** the artifact row carries `sources` `[{url, title?}]`: the picked pages, then the `url_citation` annotations the provider returned (http/https only). A provider that reports none leaves its search invisible here.

refs: server/internal/webfetch/

### Documents (lorebook) <!-- id: ddecr_library.13 -->

A document is one more source of the guided lorebook step, beside read pages, pasted text and web search. Reading and joining are the client's; the server sees ordinary guided requests, a few with PDF pages attached.

- **Reading:** PDF with a text layer, Word (`.docx`), Markdown and plain text are read in the browser, and only their text is sent. The app does no OCR.
- **Scanned pages:** PDF pages without text (every page, when a document has almost none) are cut out into PDFs of at most 10 pages. Where the connection takes PDF files (providers (ddecr_providers.4)), each is a part of its own, sent as `files` `[{name, data}]` (base64) of a `document` request and read by the model; otherwise the dialog says the pages are not read. These parts run after the text parts, so a provider that refuses them stops a run with all text read, and "Use what is read" goes on without them. Their token count is not known: the fit check leaves it out and the estimate takes a fixed figure a page. On OpenRouter a model without PDF support costs a text recognition fee of its own, which the dialog names.
- **Parts:** with a document attached, all the step's text is cut into parts (6,000 tokens by default). Each part is one request of the `document` kind, run one after another in the app's queue. Web search adds a last part, a `lorebook` request with `web_search`. The brief is optional and says what to take. A part gets the names found before it, so later parts use the same names.
- **Joining:** one entry per subject: the same name, or two entries that each list the other's name as a keyword. A text is appended when it says something new.
- **Draft:** the result is an ordinary lorebook draft, reviewed and saved like any other; nothing is saved before that.
- **Stop and resume:** the run is kept in the browser until its draft is added or discarded. A stop, a failure or a reload keeps every finished part; the part that was in flight is read again. A part whose answer hit the output limit is cut in two on retry. Closing the dialog does not stop the run; the app must stay open.
- **Several windows:** every write of a run names the stored revision it is made from (`putDocumentRun`, `deleteDocumentRun` of the UI's sync facade) and is refused when another window wrote or deleted the run since. The refused window takes over the stored run, or drops its copy when the run is gone, and stops reading; a draft typed into there stays as an ordinary draft. Only one window reads a run where the browser has locks (HTTPS or localhost).
- **Cost:** an estimate from the token count and, when the connection's price is known, the price, shown before the start.

### Flow <!-- id: ddecr_library.14 -->

1. `GET /guided` (`GuidedCatalogResponse`) returns effective kinds/catalog plus template/schema source info (shipped vs profile/request override availability; no provider call) and `shipped`, the texts of every kind without overrides, which the profile's override fields start from; `POST /guided/preview` (`GuidedPreviewRequest` -> `GuidedPreviewResponse`) renders a synchronous preview and checks fit with the same builder/tokenizer/connection limits (no provider call, no action record, no mutation); a guided `card` action on `POST /guided/actions` (`guided` owner queue, job kind `guided`) takes `{kind, brief, template?, schema?, connection_id?, context?}` (same `context`, `sources`, and `web_search` as preview; streamable/cancelable via streaming.md (ddecr_chat.18)). Card validation runs at generation admission through the space-composed `ValidateAction` hook (`guided.Manager.ValidateAction`: strict payload decode, registry kind membership, template/schema resolution/precedence, connection resolution, fit) before any action row/job (400 JSON pre-header; no provider call); replays of accepted actions skip validation; HTTP handlers add no separate preflight.
2. Server resolves template/schema (shipped -> profile -> request), checks connection/fit, calls the provider through the provider layer using the shared `generation.StreamWithPreDeltaRetry` seam (open-before-delta, `throttled`, adaptive settings injected from the profile settings owner rather than local defaults; settings errors surface as job errors), extracts JSON (balanced JSON, supports fenced/JSONC blocks), and runs the kind parser/validator (schema first, then kind contract: greeting requires greetings, instruction names unique, character description required).
3. Success emits `artifact` kind `guided` with row `{kind, artifact, sources?}` and terminal `job_done`; failure emits typed error (validation/fit before job start -> 400; provider -> `upstream` 502; malformed/truncated/contract failure -> `guided_invalid` 422 with details `{kind, reason, message, raw_tail, finish_reason, response_id, truncated, truncation_cause?, validation_errors?}` after headers via stream error event). Output-cap finish reasons are treated as truncated and never trusted; `truncation_cause` is the single truncation naming.
4. Client stepper holds request state locally (closing keeps the client session requests; reopened state revives), offers every step reachable through `next_kinds` (universe -> scenario -> greeting, lorebook, character; scenario -> greeting), applies merge targets, and saves through collection routes.

### Stepper, context, merge targets <!-- id: ddecr_library.15 -->

- **Chaining:** a universe host shows all its steps at once, so an existing universe can get lore or characters without generating a shell; each step carries the host-draft context as request `context`. Lorebook and character steps describe the draft with the accepted results already applied, including instruction (with its scope), scenario, and character text. A chat plays one scenario at a time, so other scenarios go in full only where their text is of use (lorebook, character, lore entry): the universe and scenario steps get their names and notes (the start of the text when there is no note), the greeting step its own scenario in full and the others by name and note.
- **Not in the context:** tags, created by and version of the host are metadata and are left out. The note of a universe is sent; a model writing for the card can use it.
- **Scenario or greeting:** the scenario stays in the prompt for the whole chat and the greeting scrolls out, so the shipped scenario instruction leaves the entry point and quickly changing details (time of day, mood, what happens right now) to the greeting.
- **Context parity:** preview and card generation accept the same `context`; the server formats the provided context once and feeds the identical formatted prompt to both paths so preview and generation cannot drift.
- **Session lifecycle:** client holds requests locally; closing keeps session requests; accepting one draft never waits for or cancels another; Finish adds every finished draft that was not left out, in the order they were written, where only one fits (the universe shell, an open character, one rewritten greeting) the kept one, else the newest, and a draft that would be dropped is named in a confirm first; Finish waits while a draft is being written; the stale-host guard disables Finish when the host draft changed after requests were created.
- **Lorebook artifact:** has the shape of a lorebook bundle item (book fields plus `entries`); every entry is checked with the same rules as a save. The lorebook create route takes no entries, so saving a whole book goes through `POST /bundles/import`. A character or lorebook request may carry a universe as `context`.
- **Lore entry artifact:** one entry `{key, spec}`, checked like a save. Its host is the lorebook that was open, of the library or of the open chat; the context carries the book's name and entry titles, and for a chat also its card. Finish creates the kept entries through the normal entry route, with a free title at the end of the book. A chat's book needs that chat to be open.
- **Greeting rewrite:** the greeting kind with `step.rewrite_greeting` in the context, the text to rewrite; the other greetings stay in the scenario's list. The draft holds exactly one greeting and replaces the original in the host draft on Finish; it is refused when the original changed after the request was made.
- **Merge targets:** universe replaces the shell (name/tags/note/example/instructions/post_instructions); scenarios are appended with unique names; greeting targets the selected scenario's `greetings` (fills empty places first, then appends; or replaces the rewritten one); a lorebook appends to the universe's own lore (titles kept unique); a character joins the characters of the universe as a full sheet (name kept unique), or fills a character draft on a character host (name required); per-request accept/reject; the host draft owns all changes and host Save is its only write. A reviewed lorebook or character can also be saved as its own library entry, on the user's click.

### Ownership <!-- id: ddecr_library.16 -->

| Concern | Owner | Rule |
|---|---|---|
| Kind registry, template/schema resolution, profile override validation | guided manager | shipped defaults + profile config; registry-backed for all registered kinds |
| Admission validation and scheduler connection hint | guided manager via space-composed generation hooks | `ValidateAction` / `ConnectionHint`; no provider call |
| Provider call (pre-delta retries), parsing, validation, preview | guided manager + shared generation retry seam | via provider layer; supports preview and job seam |
| Stepper/session state, host draft, merge targets | UI host layer | never persisted server-side; host draft owns all changes; host Save is the only write |
| Artifact persistence | library managers | guided never writes entities directly |

### Invariants <!-- id: ddecr_library.17 -->

- Validation is server-side and authoritative; client pre-validation is UX only.
- No server-side guided session: the same brief + overrides + formatted context + response reproduce the same validation.
- Generation never writes a chat row or library entity; the client writes through normal routes, on the user's Save; the only guided-owned write is an explicit profile template override.
- Error payloads distinguish validation failure, fit failure, provider failure, and malformed output; raw output is truncated and never trusted.
- Preview and card generation share one formatted host-context path; preview cannot drift from generation.
- Accepting one draft never waits for or cancels another; stale host draft disables Finish.
- One template/schema contract serves every kind, including character.

### Failure modes <!-- id: ddecr_library.18 -->

- Missing or blank template/schema -> `not_configured` (400); non-chat connection -> 400; fit failure -> 400 naming tokens/context; provider error -> 502; malformed or truncated output -> 422 `guided_invalid` with raw tail.
- Invalid card payload/unknown kind/bad override template or schema -> 400 validation before any action row/job; empty input, no greetings, duplicate names -> 400 before provider call.
- Output-cap truncation, provider stop, and malformed JSON are distinguishable; error details carry raw tail, finish reason, response id, truncation cause, and validation errors.
- Stale host draft after requests exist disables Finish until the host draft matches; closing a host keeps in-flight client session requests.

## Card layouts <!-- id: ddecr_library.19 -->

**Purpose:** let a card say how its stored values look in the State panel, with a few HTML tags and the same `{{= }}` expressions its commands use, without letting a card run or load anything.

A display with a `layout` ([card-format.md](../../server/docs/card-format.md)) is drawn by it, once for every entry of its data:

```
{ "name": "people", "data": "stats",
  "layout": <<<
<div class="row"><b>{{= entry }}</b> <mark>{{= value.status }}</mark></div>
<progress value="{{= value.hp }}" max="{{= value.max_hp }}"></progress>
<p class="bad" hidden="{{= value.hp > 5 }}">Badly hurt</p>
>>> }
```

[universe-custom-layout.jsonc](../../server/defaults/universe-custom-layout.jsonc) is a card to import and play that uses three of them.

refs: server/defaults/universe-custom-layout.jsonc

### What a layout can use <!-- id: ddecr_library.20 -->

| Part | Meaning |
|---|---|
| `{{= entry }}` | the name of the entry |
| `{{= value.hp }}` | a field of the entry; `{{= value }}` when it is a single value |
| any expression (ddecr_chat.46) | `value.hp <= 5 ? "hurt" : "fine"`, `100 - value.xp`, other stored values such as `world.now.place`; no dice or random numbers |
| `div p span b strong i em small h3 h4 ul ol li table tr th td br hr` | as in HTML, in the app's own type and spacing |
| `mark` | a badge |
| `progress`, `meter` | a bar with `value` and `max` |
| `img src="{{= value.look }}"` | a gallery picture, or one for each of a list; `src="lighthouse"` finds it by tags. Small, or as wide as the panel with class `big`. Never an address: nothing is loaded from outside |
| `hidden="{{= condition }}"` | leaves the tag out when the condition holds |
| `class` | `row` (side by side, spread out), `columns` (equal columns that stack when narrow), `box`, `right`, `center`, `big`, `muted`, and the colors `good`, `warn`, `bad`, `accent` |

- A field on its own can be edited where it stands; the result of a calculation cannot. A list field shows as badges.
- Colors are the app's, so a layout fits light and dark. Say what a color means in words too.
- End the text with a line break before `>>>`, so it does not run into the last tag.
- A `label`, `show`, and `actions` work as without a layout; `view` and `fields` do not matter with one.

### Guarantees and failure <!-- id: ddecr_library.21 -->

- The layout is read before any value is filled in, so HTML or `{{= }}` in a model's text is only text.
- Any other tag, attribute, or class is a mistake: there are no scripts, links, outside images, styles, or loops.
- A mistake never refuses the card. That display shows the plain list and names the mistake with its line, such as `line 4: </div> comes before the <b> of line 2 is closed`. A mistake in an expression shows once there is an entry to draw.
- A layout has at most 16 KB, 16 levels of tags, and a bounded output over all entries.

### Ownership <!-- id: ddecr_library.22 -->

| Concern | Owner |
|---|---|
| Reading and filling in | `internal/extensions/layout.go`; the result is `layouts` in `GET /chats/{id}/extensions`, and in `POST /extensions/preview` for a definition that is not saved |
| Expressions | `internal/script` |
| Drawing and editing | `StateLayout.vue` in the UI; another UI draws the same tree its own way |

refs: server/internal/extensions/layout.go, server/internal/script/, ui/nuxtui/src/components/panels/StateLayout.vue
