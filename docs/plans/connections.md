# Connection settings and pickers

Open work for D-141; deferred lead D-073. Owners: `server/src/api/`, `server/src/chat/`, `server/src/user/`, `server/src/httpapi/`, `webui/app/src/components/settings/`, and `webui/app/src/state/connections.ts`.

## D-141 - connection settings export/import

- Add JSON export/import for connection definitions: the connection, provider endpoint/API row, and chat/image/generation options.
- Secrets stay write-only: export only `secret_name`/account references, never ciphertext or plaintext; import reports unresolved secrets.
- Use existing `library.Resolve` skip/overwrite/copy collision rules and identity allocation for name conflicts.

## D-073 - connection row redesign (deferred lead)

- Connection rows show the name as title and id as meta; the full information-architecture/row redesign is open.
- Verify against the current settings connection list before authorizing.
