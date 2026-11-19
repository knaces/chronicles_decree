Character template folders live here: templates/character/<name>/.

**Loaded at profile open.** The server scans `<character-root>/**/*.json`
(default `templates/character`, override with `-character-root` /
`CHRONICLES_CHARACTER_ROOT`) when a profile space opens. Each file becomes a
library row with `source=template` and its relative path as `source_key`:

- New file -> added.
- Identical content -> duplicate (no write).
- Same `created_by` and a strictly higher dotted `version` -> updated in place.
- Otherwise the library row is kept (user edits survive restarts).

The Characters library has a **reload templates** button
(`POST /characters/reload`) that forces template-sourced rows to match the
files, so you can edit a file and press reload without restarting. IDs stay
stable (party references survive); user-created rows are untouched; deleting a
file does not delete the library row; broken files are reported as warnings.
`template.json` (this shape doc) and non-JSON files are ignored.

- `template.json` documents the sheet shape: metadata (name/note/created_by/
  version/tags/persona), the `description` and `notes` objects, and the
  optional `entries` map for full custom lorebook triggers.
- Description and notes are one object each: `content` is the prompt text and
  the remaining fields are the lorebook trigger that places it. Every field is
  optional; missing fields take the documented defaults (description: always /
  static / chat+active_party; notes: transient / fuzzy character-name keyword /
  chat only).
- `created_by` + `version` drive sharing: importing a sheet from the same
  creator with a strictly higher dotted version updates it in place; identical
  content is a duplicate; unknown/unparsable versions never auto-upgrade.
- Party prompt text lives on the profile/chat, never on character cards.
- Universe cards ship their own character files in
  `templates/universe/<Universe>/characters/<key>.json`; importing a card
  copies it into the global character library.
- The character table stores the metadata, description/notes content + trigger
  JSON, optional entries JSON, tags, config, source, and timestamps.
