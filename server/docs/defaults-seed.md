# Defaults and seeding

**Purpose.** Ship the content the server runs on (prompt definitions, guided templates/schemas, runtime config defaults, template catalogs) and materialize it into profile config with provenance, so updates never clobber user edits and every value has an origin.

## Shipped content

- Layout under `server/defaults/` (copied next to the binary as `defaults/` in packaged builds): prompt definitions (`defines/`: `guided_{universe,scenario,greeting,character,lorebook,lore_entry}.jsonc` strict `{kind,version,template,schema}` and `promptbook.jsonc` strict `{version, entries:[...]}`), runtime config catalogs (`configs/`: app, profile catalog v8, scroll, cache reference catalog v1 - served via `GET /defaults`, never seeded into profile units), and import/template catalogs (`universes/`, `characters/`, `lorebooks/`); the shipped response regex rules (`image_tag`, `preplan_summary`) are part of the profile catalog values.
- A shipped card brings its pictures in a folder with its file's name beside it, laid out as in a [card archive](card-pictures.md#one-file-with-everything): `universes/7L7_Tavern.json` and `universes/7L7_Tavern/media/`. They go into the gallery when the card is imported. A library that has the card without pictures gets them; a gallery that has some is never replaced. A folder without a card fails startup.
- These pictures were generated with AI: Z-Image Turbo (Apache 2.0) through NanoGPT, whose terms leave the output to the user. The prompt and model of each are in its `media/manifest.json` and in the gallery. Universes have a cover, characters an emblem instead of a face, since most of them are real people or known figures. 640 x 640 WebP, 12 to 42 KB each, small because they are part of the repository.
- JSONC syntax is lenient (comments, trailing commas, text blocks); schema validation is strict: unknown keys, wrong types, empty schema/invalid guided or promptbook define shapes fail startup naming file and dotted key. No built-in Go fallback copy; a missing defaults directory is an error.
- Guided define template contract: single-pass `{{NAME}}`, at most one `{{IF NAME}}...{{END}}`, exactly one `{{BRIEF}}`, runtime macros pass through literally; profile overrides `guided.<kind>.template`/`.schema` override shipped define; unresolved tags fail typed at render/preview.
- Deployment overrides merge after shipped configs and are restricted to declared namespaces; prompt/define files are shipped-only.

## Seeding

- One seed manager owns all seed units: profile domains (chat, party, image, history, generation, guided, compression, prompting), scroll, and the `promptbook` preset unit (shipped entries seeded into profile `promptbook_entry` with stable ids `user_agency`, `image_trigger`, `music_trigger`, `choices`, through the promptbook manager within seed transactions; shipped `prompting.promptbook` and `prompting.lorebook` stay `[]`; no auto-attach). Profile defaults include the default promptbook attachment list and a default lorebook attachment list alongside it; new chats materialize default attachments into `promptbook.refs`/`lorebook.refs` and clear restores shipped defaults.
- **Quick replies** (`defines/quick_replies.jsonc`, unit `quick_replies`, ids kept in every profile) come with a new profile or a profile reset only. After that they are the user's: a deleted one does not return, and one that ships later, or that an older profile never had, is listed as missing under Settings > Account > Shipped defaults until the user restores it. They come in button order, with full words as names, because short ones such as C or TS are clear only to who chose them; the texts say `OOC` because most cards forbid the narrator to play the user, and Image spells out the `<image>` tag that the regex rule `image_tag` turns into a picture, so it needs that rule and a picture connection.
- **What a new profile starts with is asked, not decided.** Shipped universes and characters are never added by themselves. `GET /library/templates` says `choice_pending` until the first successful `POST /library/templates/import`, which marks the choice in `seed_provenance` (unit `templates`); an empty selection is valid and means nothing. A failed import leaves the question open. Any row of that unit counts as chosen, so a profile that got the cards on creation is not asked. Cards that ship later wait in the list like any other one, and deleted cards stay deleted. A profile reset clears the mark, so it asks again.
- **Shipped lorebooks** (`lorebooks/`) wait under Templates and where a lorebook is attached. They are optional tools, so no choice of the start names them, none is attached by itself, and an import gives the user a copy to change. `Occasional instructions` holds instructions that join by chance or keyword for one reply: a standing instruction leaves it to the model when to follow it, a triggered one is only there when it is meant. Each entry is transient and has a `note` with what it does, what it needs and which trigger to change first; the list shows them (`entries`). One that needs something a profile may lack ships off. What must hold on every reply belongs in the promptbook, and what a setting does stays there.
- The list describes each card (its note or description, what a universe holds, whether a character is a persona) from the shipped file, so a new card needs nothing else. `picture` says that the card brings pictures; `GET /library/templates/{kind}/{name}/picture` streams the first.
- What the app needs to work is not part of the choice: settings and the promptbook entries above always apply, and the quick replies come along.
- What came in, also from an import, is the [source](libraries-sharing.md#sources) of the card, so `GET /library/templates` can say `newer` (the app ships another one) and `edited` (the library's differs from what came in). Neither updates anything by itself; a reset to the source or an import in skip mode updates a `newer` card that is not `edited`, and an import leaves an edited one alone.
- **Regex rules** are offered one by one (`prompting.regex.<list>.<id>`), because the lists also hold the user's own rules. A new profile gets the shipped lists whole. After that a shipped rule that is missing or changed is listed under Shipped defaults; restoring it replaces the rule with the same id or adds it at the end. No restore, not even of the whole `prompting` unit, removes a rule of the user's own; only a profile reset does.
- `ApplyMissing` writes only leaves absent from profile config and only absent seeded promptbook ids; reruns are idempotent and never overwrite edited config leaves or edited promptbook entries.
- Provenance per leaf (including `promptbook.<id>` entries and default attachment list leaves): status (`seeded|edited|missing`), source version, leaf hash/fingerprint (normalizing line endings/trailing spaces). Catalog version = hash of unit ids and versions (including promptbook define version). Reimport/reset can restore selected units including `promptbook`; profile reset clears promptbook entries via libraries reset hook then re-applies missing seeds.
- Skip: a catalog-hash marker suppresses update prompts for that version; only the explicit skip action writes it.
- Reimport/reset: reimport validates selected unit/leaf ids and resets only those leaves (object subtrees delete profile-only keys via null, own regex rules stay); profile reset clears content, provenance, and UI-state rows, restores shipped defaults (re-applies missing seeds), and preserves API connections/credentials and secrets.
- Prompt updates never silently overwrite edited leaves; outdated units are listed until the user updates or resets them.

## Reads

- `GET /defaults`: shipped view with sources/provenance; never profile overrides.
- `GET /profile/effective`: effective profile values (config resolver).
- Seed/reset operations are explicit routes; startup applies missing seeds idempotently through the profile bootstrap manager.

## Ownership

| Concern | Owner | Rule |
|---|---|---|
| Load and validate shipped content | defaults manager | strict, source-labeled |
| Apply, diff, reset, skip seeds | seed manager | only writer of seed markers and provenance |
| Profile config values | profile-config manager | seed manager requests patches through it |
| Guided template/schema defaults | defaults (guided) | shipped strict define files loaded/validated by defaults; resolved by guided manager with profile overrides |
| Shipped quick replies | defaults define + seed manager (writer quick reply manager) | created for a new profile, afterwards only restored on request |
| Promptbook preset entries | defaults define + seed manager (writer promptbook manager) | stable seeded ids; missing-only apply + provenance; edits never overwritten |
| Shipped templates in a library | catalog service (writers universe/character/lorebook managers) + seed manager mark | only on an import somebody asked for; the first one answers what the profile starts with |
| Default attachment lists (promptbook, lorebook) | profile catalog defaults + seed manager | shipped defaults seeded with provenance; no auto-attach library drift; reset restores shipped defaults |

## Invariants

- Shipped content is validated at startup; malformed content prevents boot with the exact file/key.
- ApplyMissing never overwrites edited values; reimport touches only selected leaves; profile reset restores shipped defaults and preserves API connections/credentials and secrets.
- No shipped universe or character enters a library without an explicit import, on creation, on an update, or on a reset.
- One seed mechanism and one provenance store; no hidden marker keys in user config.
- Defaults reads are pure; seed and reset operations are explicit and auditable.

## Failure modes

- Missing/invalid defaults or template -> startup failure with file/key.
- Partial write during seed -> per-step transactions; the next open re-applies missing leaves.
- Unknown unit/leaf id in reimport -> 400 with nothing changed.
- Reset failure -> error reported; state remains consistent with its transaction boundary.

## Future hooks

- New domains register seed units and provenance without new marker keys.
- Bundles use library formats; templates use catalog formats.
