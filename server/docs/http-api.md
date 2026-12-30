# HTTP API edge

**Purpose.** One HTTP edge for every client: middleware, auth/space resolution, strict request decoding, typed error mapping, route registration, and static fallback. Resource routes are unversioned until an external API client exists; the contract is generated from route registration.

## Middleware and request pipeline

1. **Wrap:** recover panics -> typed JSON 500 if headers are unwritten; assign `X-Request-ID`; set `nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`; record access log (request id, method, path, status, duration; successful `/healthz` polls are not logged); capture client info (remote addr, forwarded headers per trust policy); preserve flush/streaming interfaces.
2. **Route:** browser HTML navigation (GET/HEAD, non-asset path, Accept explicitly accepting `text/html` with q>0) delegates to the configured static host before route lookup, so direct navigation to a path matching or sharing an API segment receives the SPA shell when fallback is enabled; all other requests run global routes (health, capabilities, auth/account/admin) -> per-space app routes -> static host. An app path with an API request and wrong method returns JSON 405 + `Allow`, never falls through to static.
3. **Guard:** unsafe methods require same-origin `Origin`/`Referer` when present; authenticate against derived auth state (this machine and the home network auto-enter the sole active passwordless admin with a real session family + cookies on `GET /auth/status` only, which also returns the `session_id`; transparent refresh: missing/expired access cookie with a valid refresh cookie rotates via the refresh rules and sets new cookies), apply step-up gate, resolve and pin the account's space (retry once on closing space, else 503; space open failure maps to typed 503; step-up is space-less). Handlers see only their space context.
4. **Decode:** JSON body must declare `application/json` when Content-Type is present (else 415), is size-capped at 64 MiB or `http.max_body_bytes` when that is lower, disallows unknown fields, rejects trailing data, and distinguishes 400/413. Empty-body optional decode exists for commands that allow it. Exceptions with hand-written parsing: file/multipart uploads (entity gallery media uploads accept a multipart `file`/`image` part + tags/note fields or a raw image body + query), raw bytes/bundles, image byte responses, provider diagnostics, auth/account/admin flows, stream/job attach.
5. **Handler -> manager -> storage:** handlers validate transport shape and call managers; they never touch storage directly.
6. **Errors:** one envelope `{error, code}` with typed extras: conflict `current` (stage/live-action conflicts carry position/action/job fields instead), entity delete reference conflicts `references` (list of profile/card/chat reference tokens), `queue_full {limit, retry_after}`, ui-state `{current | limit/cap | bytes/cap}`, extension `{limit, cap}`, request body cap `{limit}`, validation detail, guided invalid output `{kind, raw_tail, finish_reason, response_id, truncated, truncation_cause?, validation_errors?, reason, message}` (truncated raw tail never trusted). Stable codes are shared across server and generated client contracts.

## Status mapping

| Condition | Status | Code family |
|---|---|---|
| Validation / not_configured / generate_required / bad idempotency key | 400 | `validation`, `not_configured`, `generate_required` |
| Unauthenticated | 401 | `unauthorized` |
| Forbidden / step-up required / origin mismatch | 403 | `forbidden`, `step_up_required` |
| Missing resource / job lost (unknown or lost job id before headers) | 404 / 410 | `not_found`, `job_lost` |
| Conflict, live job, in use, idempotency conflict, revision mismatch | 409 | `conflict`, `busy`, `idempotency_conflict`, `ui_state_conflict` |
| Guided output malformed/truncated/validation failure (terminal error; pre-header envelope or stream error event) | 422 | `guided_invalid` |
| A chat whose database cannot be read (`details.reason`: older, newer, damaged) | 422 | `chat_unreadable` |
| The account's own data is too old or too new for this version | 503 | `not_configured` |
| Cancelled request / deadline | 408 / 504 | - |
| Too large / unsupported media / queue full / throttle | 413 / 415 / 429 | `ui_state_too_large`, `extension_too_large`, `validation` (request body `{limit}`), `media_limit` ([media-limit.md](media-limit.md)), `queue_full`, `throttled` |
| Upstream provider failure | 502 | `upstream` |
| Unknown | 500 | `internal` (logged; never leaks internals) |

## Resource families (concise)

| Family | Purpose |
|---|---|
| Global | `GET /healthz` (liveness), `GET /capabilities` (API version, feature flags, build version), static fallback |
| Auth / account / admin | derived `/auth/status` (`mode`, `user_count`, `has_accounts`, `login_required`, `auto_login`, `setup_allowed`, `authenticated`, `account`, `step_up_required`, `session_id`, `restore_id`, and `server` before the first account), setup with the first server settings, login, refresh, logout, step-up, password change/clear, sessions, log out after inactivity (`PUT /account/idle-logout`, `POST /account/activity`); users, invitations (inactive until accept), system config, backups, admin controls |
| Profile / authoring | profile config/effective/regex/reset/seeds, defaults, guided, promptbook, quick replies, tokens/preview, search |
| Providers | API rows, connections, secrets (write-only), model catalog/lookup/fallback refresh, connection bundles, API/connection tests |
| Entities | universes, characters, lorebooks (books/entries), gallery media, SillyTavern preview/import (`POST /library/sillytavern/preview`, `POST /library/sillytavern/import`, raw PNG/JSON body, `mode`/`lorebook`/`name` query) |
| Chat | chats, settings, rows/turns, images (`GET /chats/{id}/images`, `GET /chats/{id}/images/{imageID}/bytes`, `GET /chats/{id}/audio/{audioID}/bytes`, `PUT/DELETE /chats/{id}/images/{imageID}`, `PUT /chats/{id}/images/{imageID}/anchor`, `POST /chats/{id}/images/{imageID}/move`, `POST /chats/{id}/images/{imageID}/group-delete`), party, favorites/starred entries, search, cache intent (`POST /chats/{id}/cache/intent`, ephemeral presence report, 204 no body), state snapshot (`ChatStateResponse` includes `images`, `actions`, `jobs`), actions, jobs |
| Entity media | `GET/POST /characters/{id}/media`, `PUT/DELETE /characters/{id}/media/{assetID}`, `GET /characters/{id}/media/{assetID}/bytes`; same family under `/universes/{id}/media...`; POST accepts multipart `file`/`image` + tags/note or raw image body + query (<= 8 MiB, closed image MIME set); private cache header on bytes. `GET /media/avatars` lists each gallery's first picture and the scenario covers; `POST /media/picture-prompt` answers the picture prompt of the card in the body and stores nothing |
| Guided | `GET /guided` (effective kinds/catalog/source info), `POST /guided/preview` (synchronous render + fit check, no provider call/mutation), `POST /guided/actions` (guided owner queue `card`/`cancel`) |
| Extensions / extension store | card extension definitions (card content) and read-only per-chat extension record listing (`GET /chats/{id}/extensions`); `POST /extensions/preview` shows the starting values and layouts of an unsaved definition and stores nothing; records keyed `(ext_uid, namespace, entry)` mutate only through the `/store` command with revision CAS ([extensions.md](extensions.md)) |
| Sharing | export/import (JSON bundle, tar.zip), shared folders (list/read/upload/export/import; public overwrite is admin-only; validated names, root-symlink/TOCTOU-safe reads, `Cache-Control: private, no-store` on shared file responses) |
| UI state | generic namespaced datastore reads/writes and change feed ([ui-datastore.md](ui-datastore.md)) |
| Actions / streaming | `POST /chats/{id}/actions`, `POST /characters/{id}/actions`, `POST /universes/{id}/actions`, `POST /guided/actions` (strict `{type,payload}` + required `Idempotency-Key`; SSE or `202 ActionResponse`); `GET /jobs/{jobID}` (`JobResponse`), `GET /jobs/{jobID}/events` (`Last-Event-ID` resume); no cancel route ([streaming.md](streaming.md)) |

- Route registration is literal-path based so the docs generator can extract route, request type, and response type for every route, including job/stream endpoints (no hand-maintained request-shape lists); action/job/image/guided/entity-media modules register through `DefaultRouteModules` with docsgen metadata. Raw/multipart upload routes carry upload-body docsgen metadata (content-type shapes) instead of `NoRequest`.
- `GET /capabilities` is the single handshake: API version, feature flags (streaming, UI state, features that are gated), build version. UI-specific discovery routes and per-UI ids are not part of the API.

## Ownership

| Concern | Owner | Rule |
|---|---|---|
| Middleware, routing, decode, errors, status mapping | httpapi | only HTTP body decoder and error mapper |
| Auth/step-up/space resolution | auth/space managers via edge | every app route resolves exactly one space |
| Request/response schema generation | tooling/docsgen | generated from route registration |
| Actions and streaming | generation manager + httpapi streaming layer | action queue order/idempotency and one shared SSE framing helper (`sse.go`: headers, frame format, heartbeat, flush); calls manager/job interfaces; no domain state |
| Static hosting | static host handler | [static-host.md](static-host.md) |

## Invariants

- No handler touches storage directly; managers own rules; errors are always the `{error, code}` envelope from the edge.
- Strict decode: JSON bodies require `application/json` when declared; unknown fields, non-object roots, trailing data, and oversize reject explicitly; action image payloads reuse `library.DecodeStrictJSON` through `generation` decoders.
- `POST /profile/import` and its preview write the body to a temporary file in the profile folder, up to 8 GiB; `http.max_body_bytes` bounds what is held in memory and does not apply ([profile file](libraries-sharing.md#profile-file)).
- Raw/multipart body paths share `rawBodyContentType`/`readRawBody`: 415 content-type validation, 413 `{limit}` at min(route cap, `http.max_body_bytes`), independent of the strict JSON decoder.
- One route resolves one account/space; account ids never appear in app-route paths.
- Registration is the source of truth for generated docs; a route without request/response types fails docs generation.
- Unknown fields/keys never pass silently into domain objects or provider bodies.

## Failure modes

- Panic -> 500 JSON with request id; no partial body after headers (streams terminate with an error event).
- Method mismatch on an app path for a non-navigation request -> 405 JSON, never served as an index/static file; browser HTML navigation (non-asset path, including dotted route ids) delegates to the static host first; static-asset-extension navigations keep API/static 404 behavior.
- Body decode failure -> 400/413/415 before any manager call; no partial mutation.
- Space closing/deleted -> 503 or 404; no operation runs against a closed space.
- Error after response headers (stream) -> error event + terminal event; connection closed cleanly.

## Future hooks

- **Connect-Go/RPC:** if added later, it must sit behind the same edge guard, decode, error mapping, and space resolution rather than a parallel resolver.
- New auth/admin/session endpoints join the same edge and error contract.
- Capabilities list can advertise optional feature modules without versioning routes.
