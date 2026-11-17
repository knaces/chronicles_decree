Character template folders live here: templates/character/<name>/.

- `template.json` documents the sheet shape: metadata (name/note/persona/tags),
  the required `description` text (a static lorebook entry, always inserted by
  default), the required `notes` text (a transient lorebook entry keyed by the
  fuzzy character name by default), and the optional `entries` map for full
  custom lorebook triggers.
- Description/notes triggers may be adjusted; the defaults are prefilled.
- Party prompt text lives on the profile/chat, never on character cards.
- Universe cards ship their own character files in
  `templates/universe/<Universe>/characters/<key>.json`; importing a card
  copies it into the global character library.
- The character table stores the metadata, description/notes, trigger JSON,
  optional entries JSON, tags, config, source, and timestamps.
