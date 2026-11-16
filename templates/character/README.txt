Character template folders live here: templates/character/<name>/.

- `template.json` documents the card shape: name/note/created_by/version/tags
  and description. Party prompt text lives on the profile/chat, never on
  character cards.
- Universe cards ship their own character files in
  `templates/universe/<Universe>/characters/<key>.json`; importing a card
  copies it into the global character library.
- The character table stores only these fields plus tags, config, source, and
  timestamps.
