# Connection settings and pickers

Open work for D-157, D-140, and D-141; deferred lead D-073. Owners: `server/src/api/`, `server/src/user/`, `server/src/httpapi/`, `webui/app/src/components/settings/`, and `webui/app/src/state/connections.ts`.

## D-157 - connection quick set

- Add compact per-type profile connection defaults to the connection surfaces (activity-rail picker and/or Settings -> Connections).
- Write the existing owners `user.config.connections.*` and `user.config.image.image_connection` through the profile sparse patch and the shared capability predicates/pickers.
- No new page or settings store; Settings -> Profile stays the full editor (`_connDefaults` is the only writer).
- Tests cover the write and the absence (unset stays inherited).

## D-140 - upstream provider picker

- Replace the free-text provider slug (aggregate-router upstream; blank = auto) with a cached per-protocol provider list and an editable text selector.
- OpenRouter and NanoGPT expose different provider payloads; add a cached catalog like `model-catalog` and a graceful fallback when a provider cannot enumerate.
- Direct OpenAI/Kobold connections ignore the selector.
- Trigger: aggregate-router users cannot discover a valid upstream provider without external lookup.

## D-141 - connection settings export/import

- Add JSON export/import for connection definitions: the connection, provider endpoint/API row, and chat/image/generation options.
- Secrets stay write-only: export only `secret_name`/account references, never ciphertext or plaintext; import reports unresolved secrets.
- Use existing `library.Resolve` skip/overwrite/copy collision rules and identity allocation for name conflicts.

## D-073 - connection row redesign (deferred lead)

- Connection rows show the name as title and id as meta; the full information-architecture/row redesign is open.
- Verify against the current settings connection list before authorizing.
