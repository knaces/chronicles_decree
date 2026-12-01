# Identity prefixes and group-folder sharing

> **Status:** archived 2026-11-27. Landed/superseded record: frozen history,
> not current behavior. Any `Remaining`, `Open questions`, `Gaps`, unchecked
> box, or deferred list below is closed or carried in [PLAN.md](../../plans/PLAN.md);
> never read it as pending work.

**Status:** Landed. Frozen record; see the banner above.

## Part A — date-code prefix on universe and character names

### Format

```
<code>[<letter>]_<display>
```

- `code` = `base36((YY * 366) + dayOfYear)`, **UTC**, uppercase, unpadded.
- `letter` = optional one-symbol disambiguator from `[0-9@A-Z]`, allocated in
  ASCII order (`0`–`9`, `@`, `A`–`Z`) for a code that already has a name on the
  same day. The class holds 37 symbols: 37 duplicate slots, 38 same-name
  entities per calendar day.
- `display` = the human name; never contains the prefix.

Verified codes:

| Date (UTC) | value | code |
|---|---|---|
| 2026-01-01 | 9517 | `7CD` |
| 2026-11-15 | 9835 | `7L7` |
| 2026-12-31 | 9881 | `7MH` |
| 2027-01-01 | 9883 | `7MJ` |
| 2030-06-15 | 11146 | `8LM` |

Canonical vs. display examples:

| Canonical `name` | Display |
|---|---|
| `7L7_Mira` | `Mira` |
| `7L70_Mira` | `Mira` |
| `7L7A_Mira` | `Mira` |
| `7MH_CYOA` | `CYOA` |

### Stripping

One definition, used everywhere a name is shown or prompting:

```go
// Anchored: names always start with the prefix. No word-boundary variant.
var prefixRe = regexp.MustCompile(`^[0-9@A-Z]{3,4}_`)
func DisplayName(name string) string { return prefixRe.ReplaceAllString(name, "") }
func PrefixOf(name string) string    { return prefixRe.FindString(name) }
```

- `DisplayName`/`PrefixOf` match both the 3-char base and the 4-char
  disambiguated form; the `@` slot is accepted in any position so a
  hand-created prefix never fails to strip.
- Applied only at the name source. There is no prose-wide sanitizer: a
  text-wide `[0-9@A-Z]{3,4}_` pattern would also eat legitimate tokens such as
  `HTTP_` or `NASA_`.
- **Reserved names:** a display name may not itself match
  `^[0-9@A-Z]{3,4}_` (reject at create/update with a validation error).
  Otherwise stripping is ambiguous and a user could name something
  `NPC_Bob`.

### Creation, import normalization, conflicts

**Creation.** Every universe and character created through the system gets the
3-char code for the current UTC day (no letter). A duplicate canonical name is
a conflict error — the reminder is the feature. Creation never auto-allocates a
letter.

**Import normalization.** Any imported identity whose name does not match
`^[0-9@A-Z]{3,4}_` is prefixed with the 3-char code for the import day before
conflict resolution (`Mira` → `7L7_Mira`). This covers hand-made bundles,
hand-built folders, and malformed cards. A well-formed export carries its
original prefix and keeps it. The same rule applies to JSON and bundle imports,
and to the universe folder importer. Hand-creating entities directly in the
data directory is unsupported (documented); the loader still tolerates them and
the next import normalizes them.

**Re-import dedupe (the same file, imported twice).** Before any mode handling,
compute a fingerprint of the **primary document** and compare it with the
existing entity of the same canonical name:

```go
// identity.Fingerprint: decode -> canonical JSON (sorted keys) -> sha256.
// Universe: characters cleared. Character: id/source/source_key/timestamps zeroed.
func Fingerprint(v any) (string, error)
```

- Same canonical name + same fingerprint → action `duplicate`, no write, no
  letter allocation, regardless of `mode`. Reported as its own counter so the
  UI can say "already imported".
- Same canonical name + different fingerprint → normal mode handling below.
- Different name + same fingerprint → allowed (an intentional copy under a new
  name; name is identity).
- Assets are **not** part of the fingerprint. A re-import that only changes
  assets is reported `duplicate`; use `mode=overwrite` to refresh them. Making
  the fingerprint cover the folder (and the archive) is the manifest-v3
  integrity item in Part B.
- Fingerprints are computed on decoded values, so whitespace, key order, and
  hand-edited formatting do not defeat the check.

**Import conflicts (`mode=copy`).** Allocate the next symbol for the same code
in ASCII order `0`–`9`, `@`, `A`–`Z`:

```
7L7_Mira → 7L70_Mira → … → 7L79_Mira → 7L7@_Mira → 7L7A_Mira → … → 7L7Z_Mira
```

That is 37 duplicates per day and name (38 same-name entities). When all 37
are taken, the import fails with a conflict (409) and the user deletes
something to make room. There is **no** `(2)` fallback. `skip` and `overwrite`
keep their present meaning.

**Filesystem safety.** The code is base36 and the disambiguator is
`[0-9@A-Z]`, so the prefix stays within printable ASCII: safe on Windows, no
reserved characters, no case ambiguity. Display names are otherwise
unrestricted.

### Rename

The prefix is immutable. `PATCH` updates the display part only: strip any
prefix the client sent, then rebuild `name = PrefixOf(old) + newDisplay`,
re-checking uniqueness. A rename therefore never changes the creation date or
the disambiguator.

### Where display names are required

Character names reach prompts; universe names do not. Every prompt-facing site
must render `DisplayName()`:

| Site | Function |
|---|---|
| Cast block | `character.RenderParty` (`## <name>`) |
| Party label / `{{party}}` | `chat/universe_prompt.go` `partyLabel`, `partyReactionText` |
| Party directive | `chat/party_turns.go` ("Write <name>…") |
| Speaker tags | `chat/reply.go` `messagesFromPayload` via `memberNameMap` |
| Deferred party notice | `chat/universe_prompt.go` `deferredPartyNotice` |
| Grouped parsing | `chat/party_turns.go` `matchMember` — the model only sees display names, so match display |
| UI | character/universe libraries, party picker, chat explorer, menus, export lists |

Guard: a golden prompt test collects the seeded entities' actual prefixes and
asserts none of them appears in any payload block. Do not scan for a generic
`[0-9@A-Z]{3,4}_` pattern — `HTTP_`/`NASA_` in prose would false-positive.

### Storage

- `character.name` stays the unique canonical name; no new column.
- Universe card `name` is the canonical name and the folder name; nothing else
  changes (`ExportFolder`, references, archives).
- Pre-release, amend the v1 baseline rather than appending a migration. No
  backfill: every row/card is created or imported through the prefix path.

### Rejected

- **3-char user hash:** only helps same-day cross-profile imports, which are
  rare and already resolvable by letter allocation; it also embeds an account
  fingerprint in every name.
- **Stored `prefix` column:** the regex is sufficient once names are canonical
  and prefix-like display names are rejected.
- **Backfill of existing data:** pre-release, nothing to preserve.
- **`(2)` suffix on identity imports:** replaced by letter allocation. The
  suffix survives only for promptbooks and lorebooks, which are not
  prompt-visible.

### Acceptance

- `identity` unit tests: code vectors above, UTC day boundaries, allocation
  order `0`–`9`/`@`/`A`–`Z`, exhaustion after 37 duplicates is a conflict
  error, `DisplayName`/`PrefixOf` pairs, reserved display rejection.
- Fingerprint tests: stable across whitespace and key order; different after a
  field edit; universe `characters` excluded; character volatile fields zeroed.
- Prompt golden test: none of the seeded prefixes appears in a block.
- Import tests: `mode=copy` of `7L7_Mira` yields `7L70_Mira` (display `Mira`);
  a prefix-less `Mira` becomes `7L7_Mira` on import; importing the same file
  twice reports `duplicate` and leaves the library unchanged; exports preserve
  the prefix.

## Part B — zstandard group-folder bundles

### Current state

`server/src/bundle` + `httpapi/bundle_routes.go` already implement tar+zstd with
a JSON manifest (`format: chronicles-decree`, `version: 3`, `kind`, `name`,
`exported_at`, `files`) and one root folder per entity:

```
bundle.json
universe_CYOA/CYOA.json
universe_CYOA/characters/*.json
universe_CYOA/assets/*
universe_CYOA/lorebooks/*        reserved
character_Mira/character.json
character_Mira/images/*          reserved
```

Routes: `GET /export/bundle?kind=universe|character&name=` and
`POST /import/bundle?mode=skip|overwrite|copy` (raw `application/zstd`).
Safety: entry/size/path limits, traversal and duplicate rejection, templates
never overwritten.

### Contract to keep

1. One root folder per entity, named `<kind>_<canonical name>`; nothing at the
   archive root except `bundle.json` and entity folders.
2. The primary JSON file is the source of truth; namespaced auxiliary folders
   (`characters/`, `assets/`, `images/`, `lorebooks/`) are preserved verbatim.
3. `mode` applies per entity, never across entities.
4. JSON bundles stay valid without the archive; the archive only adds assets.
5. With Part A the folder is `universe_7L7_CYOA`; an import missing the prefix
   is prefixed with the import-day code, and a conflict allocates a letter.
6. Re-importing an identical entity is a no-op: the primary-document
   fingerprint reports `duplicate` before any mode handling.

### Gaps (unscheduled)

| Gap | Note |
|---|---|
| Character images have no producer | Resolved: the entity gallery and Imagine routes write `character.images` files and bundles export/import them. |
| Chat bundles | D-038; container is ready, branching data model is the prerequisite. |
| Integrity data | Resolved (2026-11-20): manifest v3 carries `files: [{path,size,sha256}]`, import validates it, and v2 archives stay readable. |
| Universe lorebooks | Embedded in the card; `lorebooks/` is reserved only. |
| Promptbook refs | Cards no longer cite promptbooks; only profile/chat refs exist, and bundles do not carry them. |
