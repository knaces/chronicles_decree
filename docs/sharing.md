# Sharing

Promptbook public/local scope has been removed. Every promptbook entry belongs
to one profile. Sharing has two layers: the primary JSON bundle and an optional
tar.zst archive for external sharing with assets.

## JSON bundles (primary)

```json
{
  "format": "chronicles-decree",
  "version": 1,
  "kind": "promptbook | character | lorebook | universe",
  "exported_at": "...",
  "items": [...]
}
```

- Export: `GET /export?kind=<kind>&name=<optional name>`.
- Import: `POST /import?mode=skip|overwrite|copy` with a bundle body.
- No secrets, API keys, or connection credentials are exported.
- Universe bundles use the current profile's private universes; global
  templates can be exported and then imported privately.
- `mode=copy` allocates the next identity slot for characters and universes
  (`7L7_Mira` → `7L70_Mira`, display name unchanged); promptbooks and lorebooks
  keep the numeric suffix (`Name (2)`).
- A JSON export is the entity's data only: no characters folder, no assets.

## Identity prefixes

Universes and characters created through the app carry a UTC date code:
`base36((YY*366)+dayOfYear)`, 3 chars, plus an optional duplicate slot from
`[0-9@A-Z]`, then `_display` (`7L7_Mira`, `7L70_Mira`). The prefix is the
storage identity (uniqueness, folder, references, exports); UI labels and
prompts render `identity.DisplayName`.

- Manual creation of an existing name is a conflict; creation never
  auto-allocates a slot.
- Imports normalize a missing prefix to the import day, then: identical
  content → `duplicate` (no write), same creator + higher dotted-numeric
  version → `updated` in place, otherwise `skip|overwrite|copy` (copy
  allocates the next slot; exhaustion is a 409).
- Import responses report `duplicates` and `updated` alongside
  `added|renamed|overwritten|skipped`.

## Optional tar.zst archives

For external sharing where a universe's folder or a character's images matter,
`/export/bundle` and `/import/bundle` wrap a folder tree in a zstd-compressed
tar. JSON import/export is unchanged and independent of this layer.

```
bundle.json                    {"format","version":3,"kind","name","exported_at","files":[...]}
universe_CYOA/CYOA.json         primary card, folder-named (legacy
                                universe.json still imports; the archive may
                                wrap the folder as universe_<name>)
universe_CYOA/characters/*      prebuilt characters
universe_CYOA/assets/*          associated images/files
universe_CYOA/images/*          tagged cover gallery (default = first asset)
universe_CYOA/lorebooks/*       reserved for separated lorebooks
character_Mira/character.json   primary sheet (images[] names its gallery)
character_Mira/images/*         gallery files (uploaded or bundled)
```

- Export: `GET /export/bundle?kind=universe|character&name=<optional>`; no name
  exports every entity of that kind. Response is `application/zstd` with a file
  named `universe_CYOA.tar.zst`, `character_Mira.tar.zst`, or `universe_all.tar.zst`.
- Import: `POST /import/bundle?mode=skip|overwrite|copy` with the archive as the
  raw body (`Content-Type: application/zstd`).
- Universes import into the profile's private root only; templates are never
  overwritten. `copy` suffixes the name and rewrites the card. Character gallery
  files land in `<data>/users/<id>/characters/<slug>/`; universe galleries ride
  inside the copied folder.
- The response reports each installed entity and its action:
  `{"kind":"universe","items":[{"name":"CYOA (2)","action":"renamed"}],"added":0,"renamed":1,"skipped":0,"duplicates":0,"updated":0}`.
  `action` is one of `added|overwritten|renamed|skipped|duplicate|updated`.
- Limits: bounded entry count, per-file and total uncompressed size, and path
  length; `..`, absolute paths, duplicate entries, and non-regular tar entries
  are rejected.
- Integrity: `bundle.json` carries `files: [{path,size,sha256}]`; import
  verifies every entry's size and SHA-256. v2 archives without the list remain
  readable; v3 archives with a missing, extra, or tampered entry are rejected.
- The archive is optional: a plain JSON bundle remains valid and importable.

## Shared folders

Two drop areas share the same file rules:

- **Public** — `data/shared/`, visible to every authenticated profile.
- **Profile** — `users/<id>/shared/`, private to that profile (never listed by
  another account).

Both enforce:

- flat sanitized names; no path traversal
- `.json`, `.md`, `.txt`, `.zst` only (32 MB per file)
- list/download/upload/delete
- UI: Settings → Shared has a public card and a profile card (upload, import a
  local `.zst`, or import a shared file)

Use the public folder to leave a bundle or a short note for another profile, or
to download a bundle and post it on a website. The profile folder is a personal
drop area with the same import flow. Import from the same screen.

## Notes

- Chat sharing is bundle-dependent (turns + cast + images + lorebook + state)
  and is deferred (D-038). Internal chat branching does not use bundles.
- Import never overwrites a profile's unrelated data; conflicts are per item.
- Per-profile backups include `users/<id>/shared/`; the system folder is copied
  as `shared/`.
