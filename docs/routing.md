# Routing

Full generated tables: [generated/routes.md](generated/routes.md).

## HTTP

Default listen: `127.0.0.1:8080` (`-listen` or `defaults.json`).

- JSON REST for control.
- SSE for reply/job streaming and replay.
- Static hosting for the built webui.
- Every response carries `X-Request-ID`; `httpapi.Wrap` recovers panics and logs
  method/path/status/duration.
- Write routes require `application/json`, cap bodies at 64 MB, reject trailing
  JSON, and disallow unknown fields.
- Error mapping: validation 400, not found 404, in-use 409, canceled 408,
  deadline 504, unknown 500.

### Route groups

| Group | Paths |
|---|---|
| Health/defaults | `GET /healthz`, `GET /defaults` |
| User | `GET/PUT /user` |
| Promptbook | `GET /promptbook`, `GET/PUT/DELETE /promptbook/{name}` |
| Characters | CRUD under `/characters`, plus `POST /characters/import` |
| Secrets | `GET /secrets`, `PUT/DELETE /secrets/{name}` |
| APIs/connections | CRUD under `/apis` and `/connections`, model discovery, connection test/health |
| Chats | CRUD `/chats`, `PATCH` settings, context/payload/keepalive |
| Turns | `GET/POST /chats/{id}/turns`, patch/delete/move/compressed |
| Party | `GET/POST /chats/{id}/party`, put/delete member |
| Jobs/replies | reply, regenerate, jobs list/get/events/cancel/clear, swipe routes |
| Images | list/start/get asset/delete under `/chats/{id}/images` |
| Lorebooks | `/lorebooks`, `/lorebook`, `/lorebook/entry` with `type`/`id`/`entry` |
| Universes | list/get/put/delete/copy/reload under `/universes` |
| Generation | `GET /generation/limits` |
| Static | `GET /` and `/default/` |

SSE endpoints:

- `GET /chats/{id}/events` — replay buffered events (legacy).
- `GET /chats/{id}/jobs/{jobID}/events?after=N` — resumable per-job stream.

## Frontend

Precedence in `webui/app/src/router.ts`:

```
?window=<component>  >  ?chat=<id>  >  ?landing=1  >  landing
```

- `/default/` with no params is the landing page; it never auto-resumes.
- Opening a chat pushes `?chat=<id>`; closing pushes the bare landing URL.
- `popstate` re-applies the route, so Back/Forward move between landing and
  chats.
- Invalid chat IDs fall back to landing via `replaceState`.

Child windows use `?window=<kind>` and optionally `&chat=<id>`:

- `chat-history`
- `last-reply`
- `prompt-bar`
- `party-manager`
- `media-rail`
- `settings`

Child windows share the bundle and synchronize via BroadcastChannel. Pinned
windows keep their chat; unpinned windows fall back to the remembered chat.

Master-window overlays (not URL-routed except the settings window):

- settings
- library (`universes`, `promptbook`, `characters`)
- chat settings
- chat lorebook (global or current chat)
- payload preview

Overlay state is a discriminated union in `components/app-overlays.ts`;
`app-shell` owns only the active overlay slot.

## Static hosting

- `httpapi.MountStatic(mux, root)` serves `GET /` from the built webui.
- API patterns win by ServeMux specificity.
- `-webui-root` defaults to `<exe dir>/webui`.
- Packaging copies `webui/index.html` + `webui/default/` to `builds/webui/`.
