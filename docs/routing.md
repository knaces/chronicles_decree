# Routing

> **Legacy narrative (fold pending).** The canonical page is
> [subsystems/http.md](subsystems/http.md); machine facts are
> [generated/routes.md](generated/routes.md). Fold this page into `http.md` at
> its verification pass (D-154).

Full generated tables: [generated/routes.md](generated/routes.md).

## HTTP

Default listen: `127.0.0.1:8080` (`-listen`, `CHRONICLES_LISTEN`, or
`defaults/configs/app.json`). One bind address: wildcard hosts (`0.0.0.0`,
`::`, or an empty host) are accepted, CIDR ranges are not. See
[deploy.md#shipped-config-file](deploy.md#shipped-config-file).

- JSON REST for control.
- SSE for reply/job streaming and replay.
- Static hosting for the built webui.
- Every response carries `X-Request-ID`; `httpapi.Wrap` recovers panics and logs
  method/path/status/duration.
- Write routes reject a non-JSON content type (a missing `Content-Type` is
  treated as JSON for non-browser clients), cap bodies at 64 MB, reject trailing
  JSON, and disallow unknown fields.
- Error mapping: validation 400, not found 404, in-use/busy 409, queue-full 429,
  canceled 408, deadline 504, unknown 500. Queue/busy mapping uses `apperr`
  sentinels, not concrete manager types.

### Route groups

| Group | Paths |
|---|---|
| Health/defaults | `GET /healthz`, `GET /defaults` (public) |
| Tokens | `POST /tokens` (editor token counts with an optional connection tokenizer) |
| Guided drafts | `POST /guided/card` (one chat connection drafts a validated universe shell, character, scenario, or greeting set from the profile-editable template + schema; a scenario/greeting request carries the current card references; returns the draft unsaved) · `POST /guided/preview` (builds the same messages and returns their token count, encoding, sections, and connection context size; no provider call) · `GET /guided` (effective template/schema per scope + the variable/flag/macro catalog) · `PUT /guided/{kind}` (save one profile guide) · `DELETE /guided/{kind}` (restore the seeded copy) |
| Auth | `GET /auth/status`, `POST /auth/setup`, `POST /auth/login`, `POST /auth/logout`, `POST /auth/refresh`, `POST /auth/step-up`, invite validation/acceptance |
| Account | `/account/password`, `/account/sessions`, `/account/sessions/{id}`, `/account/sessions/revoke-others` |
| Accounts | admin-only `GET/POST /users`, `POST /users/invite`, `PATCH/DELETE /users/{id}`, password/invite routes |
| System | admin-only `GET/PUT /system` (auth mode, listen/port; restart required) |
| Backups | admin-only `GET/POST /system/backups`, `GET /system/backups/{name}`, download, `DELETE`, `GET /system/backups/pending`, `POST /system/backups/{name}/restore` (staged; applies on restart) |
| User | `GET/PUT/PATCH /user` (current profile only; PATCH is the sparse merge) |
| Promptbook | `GET /promptbook`, `GET/PUT/DELETE /promptbook/{name}` (private to profile) |
| Characters | CRUD under `/characters`, plus `POST /characters/import`, `POST /characters/reload` (template sync), and the tagged gallery (`POST /characters/{id}/images`, `POST /characters/{id}/images/generate` (Imagine), `GET/PATCH/DELETE /characters/{id}/images/{file}`, `PUT /characters/{id}/images/primary`) |
| Quick replies | `GET /quickreplies`, `POST /quickreplies/reorder`, `GET/PUT/DELETE /quickreplies/{name}` (profile-scoped snippets + slash shortcuts) |
| Secrets | `GET /secrets`, `PUT/DELETE /secrets/{name}` |
| APIs/connections | CRUD under `/apis` and `/connections`, provider catalog, model discovery, connection test/health |
| Local client address | `GET /client-info` (optional `connection_id`) |
| Chats | CRUD `/chats`, `PATCH` settings (incl. `name`, `regex_disabled`, `actions`), context/payload/keepalive/close, `POST /chats/{id}/branch` |
| Search | `GET /search?q=&scope=profile\|chat&chat=&role=&member=&origin=&before=&after=&limit=&offset=` (ranked FTS5 history search; empty `q` lists recent turns) |
| Turns | `GET/POST /chats/{id}/turns`, patch/delete/move/compressed |
| Party | `GET/POST /chats/{id}/party`, put/delete member, `POST /chats/{id}/party/generate` (out-of-turn reactions) |
| Starred lore | `GET/POST /chats/{id}/favorites`, `POST /chats/{id}/favorites/reorder`, `DELETE /chats/{id}/favorites/{favoriteID}` (per-chat references to lorebook entries) |
| Reply commands | `POST /chats/{id}/db {command}` (composer `/db`; `/lastreply` is model/rule-only) |
| Jobs/replies | `POST /chats/{id}/reply`, regenerate, continue (new message), jobs list/get/events/cancel/clear, and `GET /jobs/{jobID}` (any job by id, used by entity Imagine polling) |
| Turn drafts | `GET /chats/{id}/groups`, `GET /chats/{id}/drafts`, select/edit/regenerate draft, commit group |
| Images | list/start/get asset/delete under `/chats/{id}/images` |
| Lorebooks | `/lorebooks` listing only (`return`/filters); `/lorebook` whole-book GET/POST/PUT/DELETE; `/lorebook/entry` single-entry CRUD (`entry` required) |
| Universes | list/get/put/delete/copy/rename/reload under `/universes` (private + templates; list summaries carry the derived `created` date; an empty copy name auto-`COPY`/`COPY 2`; rename migrates chat/override/character references), plus the tagged gallery (`POST /universes/{name}/images`, `POST /universes/{name}/images/generate` (Imagine), `GET/PATCH/DELETE /universes/{name}/images/{file}`, `PUT /universes/{name}/images/primary`) and folder character-card authoring (`POST /universes/{name}/characters`, `PUT/DELETE /universes/{name}/characters/{key}`, `POST /universes/{name}/characters/{key}/copy`) |
| Share | `GET /export`, `POST /import` (JSON); `GET /export/bundle`, `POST /import/bundle` (tar.zst); `/shared` public and `/shared/private` profile list/upload/download/delete |
| Generation | `GET /generation/limits` |
| Static | `GET /` and `/default/` (including the PWA `manifest.json`, icons, and `apple-touch-icon` copied from `app/public`) |

Turn pulls:

```
GET /chats/{id}/turns?before=<position>&limit=200&role=&member=&origin=&q=&focus=<turnID>
```

- Defaults to the newest window; `before` walks older, `focus` ends at one turn.
- Turn filters (`role`, `member`, `origin`, `q`) are for the history browser.
- Response: `{ turns, has_more, next_before }`.
- `POST /chats/{id}/turns` returns the refreshed newest tail window.

Image pulls:

```
GET /chats/{id}/images?before=<position>&limit=100&turn=<turnID>
```

- Response: `{ images, has_more, next_before }`.

Search:

```
GET /search?q=dragon&scope=profile&role=user&origin=party&limit=20&offset=0
GET /search?q=dragon&scope=chat&chat=12
```

- `scope=profile` fans out over up to 100 chats (newest activity first) and
  merges by rank; `scope=chat` requires `chat`.
- Response: `{ hits, chats_searched, truncated }`. Each hit carries
  `chat_id`/`chat_name`, `turn_id`, role/member/owner/origin, timestamp, score,
  a plain `snippet`, and rune-index `highlights`.
- Bad FTS5 syntax returns 400 `validation`.

Provider/endpoint routes:

```
GET  /providers
GET  /client-info?api_id=<id>&connection_id=<id>
GET  /apis/{id}/models
GET  /connections/{id}/models
POST /connections/{id}/test
```

Provider protocols are `openai`, `koboldcpp`, `openrouter`, and `nanogpt`. API rows own the protocol,
human name, and endpoint policy; connection rows own model/generation profiles.
Endpoint modes are `api`, `client`, and `fixed`; `bridge` is reserved.
Browsers may send `X-Chronicles-Client-IP` as a validated hint.

Auth:

- Single mode autologins user 1 only while that account has no password.
- Passworded single mode and multiuser require the `chronicles_session` cookie.
- Public routes: health, defaults, auth status/setup/login/logout, invite
  validation/acceptance, static UI.
- Account routes require authentication; admin routes are `/users*`, `/system*`.
- The setup route is loopback-only and only works while no account exists.
- Last-admin protection blocks deleting/demoting the only remaining admin.

Profile scoping:
- App routes are dispatched to the authenticated user’s space; `/chats/1` means
  that user’s chat 1.
- No normal route accepts another user ID.


SSE endpoints:

- `GET /chats/{id}/jobs/{jobID}/events?after=N` — resumable per-job stream. The
  legacy chat-wide `GET /chats/{id}/events` replay route is retired; job events
  are the only streaming path.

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

### Menus

`components/menu/` renders the landing and chat menu bars from a nested
`MenuItem` tree. Root entries open on click and, once a menu is open, on hover.
Entries with `children` render a submenu on hover intent or click; leaves emit
`menu-select { id, path, item }`, and the host dispatches the item's typed
`MenuCommand` through `menu/commands.ts`. The component closes on outside click,
closes the deepest menu on Escape with focus restore, supports arrow navigation,
closes on viewport resize/scroll, scrolls long panels, and flips panels at
viewport edges. Custom items render arbitrary content without closing the menu
(used for the compressor controls). Menu buttons carry `data-menu-id` for
stable UI/E2E targeting.

- Landing: brand · **Generation ▾** (Connections, Global Queue, Images) →
  Universes → Promptbook → Characters → Lorebooks · **Settings ▾** (tab list +
  Users for admins; no Generation row) · **Search history** last · Compress.
- Chat: universe/scenario label · Chat settings · Context · Lorebooks (attached
  view) · Party panel · Activity panel · **Global ▾** (**Generation ▾** first,
  the same libraries in the same order, **Settings ▾**, **Debug ▾**, Compress).
  Global → Lorebooks opens the all-books view. **Close chat** is a red header
  button left of the chat label (not a menu item), and the action cluster
  collapses into **More ▾** below 1120px.
- The Generation entry opens the workspace page directly (`open-settings { tab }`
  at Connections/Global Queue/Images); Settings tabs open the Settings surface
  at the chosen tab via the same command; Users emits `open-users`; Debug emits
  `open-debug-window { tab }`, which opens the `debug` child window.

Below 900px the landing menu collapses into one compact `app-menu` accordion
trigger (**Menu ▾**) whose sections expand inline; the desktop menu and the chat
header's **More ▾** overflow are unchanged.

Child windows use `?window=<kind>` and optionally `&chat=<id>`:

- `chat-history`
- `party-manager`
- `media-rail`
- `activity`
- `settings` (optionally `&tab=<tab>` for a deep link; `tab=connections|queue|images`
  opens the Generation workspace page at that pane, the header reads Generation,
  and the old `tab=generation` still opens the queue)
- `chat-settings` (optionally `&chat=<id>` and `&tab=general|images|history`; standalone layout, popped out from the Chat Settings overlay)
- `chat-starred` (per-chat starred lorebook entries; edits autosave)
- `debug` (optionally `&tab=overview|capture|images|terminal`; Overview holds
  the payload preview + connection checks, Capture the bounded job request log,
  Images the image lab, Terminal the live client activity log)
- `context`
- `turn-detail` (`&turn=<id>` for a committed turn, or `&draft=<key>` for an open
  draft; Original/Compressed/Summary/Thinking/Prompt/Payload tabs)
- `chat-lorebook`
- `global-lorebook`
- `ui-kit` (living design-system reference)

Child windows share the bundle and synchronize via BroadcastChannel. Pinned
windows keep their chat; unpinned windows fall back to the remembered chat.
`debug`, `global-lorebook`, and `ui-kit` are useful without a chat and skip the
remembered chat bootstrap when no `chat` parameter is present.

Master-window overlays (not URL-routed except the settings window):

- settings
- users
- library (`universes`, `promptbook`, `characters`)
- chat settings (tabbed: General, Images, History)
- chat starred (starred lorebook entries, quick edits)
- chat lorebook (global or current chat)
- history browser (older/filtered pull windows)
- connection guide (missing/unselected chat or image connection; hands off to Settings → Connections or Chat Settings)
- context inspector (payload sections, budget, rebuild countdown)
- preview (pre-send payload preview)

Overlay state is a discriminated union in `components/overlays/app-overlays.ts`;
`app-shell` owns only the active overlay slot.

## Static hosting

- `httpapi.MountStatic(mux, root)` serves `GET /` from the built webui.
- API patterns win by ServeMux specificity.
- `-webui-root` defaults to `<exe dir>/webui`.
- Packaging copies `webui/index.html` + `webui/default/` to
  `builds/<target>/webui/`.
