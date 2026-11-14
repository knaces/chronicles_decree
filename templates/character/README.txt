Character template folders live here: templates/character/<name>/.

- `template.json` documents the card shape: name/note/created_by/version/tags,
  description, party_single_response_pre/post (appends to the defaults.json
  base individual prompt), and image_style.
- Universe cards ship their own character files in
  `templates/universe/<Universe>/characters/<key>.json`; importing a card
  copies it into the global character library.
- The character table stores only these fields plus tags, config, source, and
  timestamps.
