---
id: ddecr_access
kind: design
---
# Accounts, security, hosting and reports

## HTTP API edge <!-- id: ddecr_access.1 -->

**Purpose.** One HTTP edge for every client: middleware, auth/space resolution, strict request decoding, typed error mapping, route registration, and static fallback. Resource routes are unversioned until an external API client exists; the contract is generated from route registration.

### Middleware and request pipeline <!-- id: ddecr_access.2 -->

1. **Wrap:** recover panics -> typed JSON 500 if headers are unwritten; assign `X-Request-ID`; set `nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`; record access log (request id, method, path, status, duration; successful `/healthz` polls are not logged); capture client info (remote addr, forwarded headers per trust policy); preserve flush/streaming interfaces.
2. **Route:** browser HTML navigation (GET/HEAD, non-asset path, Accept explicitly accepting `text/html` with q>0) delegates to the configured static host before route lookup, so direct navigation to a path matching or sharing an API segment receives the SPA shell when fallback is enabled; all other requests run global routes (health, capabilities, auth/account/admin) -> per-space app routes -> static host. An app path with an API request and wrong method returns JSON 405 + `Allow`, never falls through to static.
3. **Guard:** unsafe methods require same-origin `Origin`/`Referer` when present; authenticate against derived auth state (this machine and the home network auto-enter the sole active passwordless admin with a real session family + cookies on `GET /auth/status` only, which also returns the `session_id`; transparent refresh: missing/expired access cookie with a valid refresh cookie rotates via the refresh rules and sets new cookies), apply step-up gate, resolve and pin the account's space (retry once on closing space, else 503; space open failure maps to typed 503; step-up is space-less). Handlers see only their space context.
4. **Decode:** JSON body must declare `application/json` when Content-Type is present (else 415), is size-capped at 64 MiB or `http.max_body_bytes` when that is lower, disallows unknown fields, rejects trailing data, and distinguishes 400/413. Empty-body optional decode exists for commands that allow it. Exceptions with hand-written parsing: file/multipart uploads (entity gallery media uploads accept a multipart `file`/`image` part + tags/note fields or a raw image body + query), raw bytes/bundles, image byte responses, provider diagnostics, auth/account/admin flows, stream/job attach.
5. **Handler -> manager -> storage:** handlers validate transport shape and call managers; they never touch storage directly.
6. **Errors:** one envelope `{error, code}` with typed extras: conflict `current` (stage/live-action conflicts carry position/action/job fields instead), entity delete reference conflicts `references` (list of profile/card/chat reference tokens), `queue_full {limit, retry_after}`, ui-state `{current | limit/cap | bytes/cap}`, extension `{limit, cap}`, request body cap `{limit}`, validation detail, guided invalid output `{kind, raw_tail, finish_reason, response_id, truncated, truncation_cause?, validation_errors?, reason, message}` (truncated raw tail never trusted). Stable codes are shared across server and generated client contracts.

### Status mapping <!-- id: ddecr_access.3 -->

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
| Too large / unsupported media / queue full / throttle | 413 / 415 / 429 | `ui_state_too_large`, `extension_too_large`, `validation` (request body `{limit}`), `media_limit` (media-limit.md (ddecr_media.10)), `queue_full`, `throttled` |
| Upstream provider failure | 502 | `upstream` |
| Unknown | 500 | `internal` (logged; never leaks internals) |

### Resource families (concise) <!-- id: ddecr_access.4 -->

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
| Extensions / extension store | card extension definitions (card content) and read-only per-chat extension record listing (`GET /chats/{id}/extensions`); `POST /extensions/preview` shows the starting values and layouts of an unsaved definition and stores nothing; records keyed `(ext_uid, namespace, entry)` mutate only through the `/store` command with revision CAS ([extensions.md](../../server/docs/extensions.md)) |
| Sharing | export/import (JSON bundle, tar.zip), shared folders (list/read/upload/export/import; public overwrite is admin-only; validated names, root-symlink/TOCTOU-safe reads, `Cache-Control: private, no-store` on shared file responses) |
| UI state | generic namespaced datastore reads/writes and change feed (ui-datastore.md (ddecr_storage.27)) |
| Actions / streaming | `POST /chats/{id}/actions`, `POST /characters/{id}/actions`, `POST /universes/{id}/actions`, `POST /guided/actions` (strict `{type,payload}` + required `Idempotency-Key`; SSE or `202 ActionResponse`); `GET /jobs/{jobID}` (`JobResponse`), `GET /jobs/{jobID}/events` (`Last-Event-ID` resume); no cancel route (streaming.md (ddecr_chat.18)) |

- Route registration is literal-path based so the docs generator can extract route, request type, and response type for every route, including job/stream endpoints (no hand-maintained request-shape lists); action/job/image/guided/entity-media modules register through `DefaultRouteModules` with docsgen metadata. Raw/multipart upload routes carry upload-body docsgen metadata (content-type shapes) instead of `NoRequest`.
- `GET /capabilities` is the single handshake: API version, feature flags (streaming, UI state, features that are gated), build version. UI-specific discovery routes and per-UI ids are not part of the API.

### Ownership <!-- id: ddecr_access.5 -->

| Concern | Owner | Rule |
|---|---|---|
| Middleware, routing, decode, errors, status mapping | httpapi | only HTTP body decoder and error mapper |
| Auth/step-up/space resolution | auth/space managers via edge | every app route resolves exactly one space |
| Request/response schema generation | tooling/docsgen | generated from route registration |
| Actions and streaming | generation manager + httpapi streaming layer | action queue order/idempotency and one shared SSE framing helper (`sse.go`: headers, frame format, heartbeat, flush); calls manager/job interfaces; no domain state |
| Static hosting | static host handler | static-host.md (ddecr_access.28) |

### Invariants <!-- id: ddecr_access.6 -->

- No handler touches storage directly; managers own rules; errors are always the `{error, code}` envelope from the edge.
- Strict decode: JSON bodies require `application/json` when declared; unknown fields, non-object roots, trailing data, and oversize reject explicitly; action image payloads reuse `library.DecodeStrictJSON` through `generation` decoders.
- `POST /profile/import` and its preview write the body to a temporary file in the profile folder, up to 8 GiB; `http.max_body_bytes` bounds what is held in memory and does not apply (profile file (ddecr_library.5)).
- Raw/multipart body paths share `rawBodyContentType`/`readRawBody`: 415 content-type validation, 413 `{limit}` at min(route cap, `http.max_body_bytes`), independent of the strict JSON decoder.
- One route resolves one account/space; account ids never appear in app-route paths.
- Registration is the source of truth for generated docs; a route without request/response types fails docs generation.
- Unknown fields/keys never pass silently into domain objects or provider bodies.

### Failure modes <!-- id: ddecr_access.7 -->

- Panic -> 500 JSON with request id; no partial body after headers (streams terminate with an error event).
- Method mismatch on an app path for a non-navigation request -> 405 JSON, never served as an index/static file; browser HTML navigation (non-asset path, including dotted route ids) delegates to the static host first; static-asset-extension navigations keep API/static 404 behavior.
- Body decode failure -> 400/413/415 before any manager call; no partial mutation.
- Space closing/deleted -> 503 or 404; no operation runs against a closed space.
- Error after response headers (stream) -> error event + terminal event; connection closed cleanly.

### Future hooks <!-- id: ddecr_access.8 -->

- **Connect-Go/RPC:** if added later, it must sit behind the same edge guard, decode, error mapping, and space resolution rather than a parallel resolver.
- New auth/admin/session endpoints join the same edge and error contract.
- Capabilities list can advertise optional feature modules without versioning routes.

## Security: auth, spaces, secrets, admin <!-- id: ddecr_access.9 -->

**Purpose.** Protect a single- or multi-user installation: authenticate accounts, isolate per-account spaces, guard state-changing requests, encrypt secrets at rest, and keep administration explicit. Enforcement lives at the HTTP edge and in the auth/space managers; domain managers assume a resolved space.

refs: server/internal/auth/, server/internal/httpapi/, server/internal/identity/, server/internal/publiclink/, server/internal/safefs/, server/internal/secrets/, server/internal/webfetch/, server/internal/webfile/

### Accounts and derived modes <!-- id: ddecr_access.10 -->

- Modes are derived from account rows and never configured or stored: `multi` when more than one account row exists, else `single`. there is no mode-switch endpoint.
- `GET /auth/status` reports `mode`, `user_count` (account rows), `has_accounts`, `login_required` (`user_count > 1` or the sole account has a password), `auto_login` (sole active passwordless admin), `setup_allowed` (no accounts), `setup_code_required` (no accounts and the client is not loopback), `authenticated`, `account`, and `step_up_required` (a valid session family whose UA/IP-prefix signals drifted: authenticated stays false and account is null until step-up rebinds). The login system is required iff `login_required`; a passwordless account cannot log in.
- Setup creates the first active admin; the password is optional (blank creates a passwordless admin, non-empty enforces minimum length). A loopback client needs nothing else. Any other client, which includes a browser on the same machine that reaches a container through its published port, sends the setup code; from outside the home network it must choose a password too. The code is random (80 bits), made at each start, kept in memory, printed in the server log only while no account exists, compared in constant time, throttled per address, and useless once the first account exists. Clients on this machine and in the home network auto-enter the sole active passwordless admin through a normal session family and cookies (explicit derived auto-login, never a fallback); logout revokes it and the next `GET /auth/status` re-enters. The sole passwordless admin sets an initial password without a current one; signal-drift step-up is waived for passwordless auto-login sessions.
- Setup also takes the server settings chosen beside the account (`settings`, a system config patch). While no account exists, `GET /auth/status` carries `server`: the values now and what explains the choices (network address, data folder, operating system, whether an option fixes the address); an admin reads the same at `GET /admin/server-setup`. The data folder and network address are left out for a client on another machine. Order: setup code, password rules, settings, new address, account. Opening the app to other machines without a password is allowed and warned about. An address that cannot be used is taken back and refused before an account exists.
- Passwords: PBKDF2-SHA256 with per-password salt and high iterations; minimum length; usernames trimmed, lowercased, unique case-insensitively. Admin-created active accounts require a password. Adding any account row (active or invited) while the acting admin has no password requires `actor_password`, set in the same transaction (audited) and revoking the actor's other session families while preserving the current family; an actor with a password must omit `actor_password`. Other-family revocation requires the actor's family id: the HTTP edge always supplies it from the resolved session, while a direct manager caller with an empty family id skips the revocation.
- Invitations: `invite=true` creates an inactive passwordless account; invitations target inactive passwordless accounts and require the acting admin to have a password. Acceptance atomically sets the password, activates the account, creates a session, and consumes the invite (one pending invite per account, 72h TTL, hashed token); acceptance rejects while another active account has no password.
- Lockout guards: at least one active admin always exists; the last active admin cannot be demoted, deactivated, or deleted. Only another active admin can change `is_admin`/`active` or delete an account; self role change, self deactivation, and self deletion are rejected. `clear_password` and `POST /account/password/clear` are allowed only when the target is the sole account row (the route requires the current password when set, audits `password_cleared`, and keeps the session).

### Sessions and tokens <!-- id: ddecr_access.11 -->

- Access token: short-lived (15m), HttpOnly SameSite=Lax cookie (Secure on HTTPS). Refresh token: sliding 30d, signed envelope carrying family, user, device, generation, issued/expiry; only hashes are stored. Browsers share cookies between ports, so two installs on one host name sign each other out; give each its own host name.
- Rotation: refresh consumes the old token and writes the replacement pair in one transaction. Replay within the grace window (default 30s; `auth.refresh_grace_seconds=0` disables replay) returns the same winning refresh credential (server derives the winning envelope until grace expires); replay after grace or on device mismatch revokes the whole family.
- Device strictness is one rule: a missing device cookie on a device-bound family is a mismatch for both refresh and live access checks.
- Device mismatch is a hard `403 forbidden`. User-agent and IP-prefix are non-revoking risk signals: any session/admin request from a drifted family is rejected `403 step_up_required` until password step-up rebinds both signals (passwordless sole-admin auto-login waives drift; `/auth/step-up` is the only allow-drift session route).
- Verification throttling is one mechanism keyed by account+IP for login, step-up, password change, password clear, and invitation acceptance (prevents PBKDF2 CPU amplification); the in-memory map is pruned and hard-capped. Cookies clear together on logout, never on a refused request: its answer can arrive after a new sign-in (an update signs a passwordless install in while old requests are still under way) and would take that session's cookies. Rotation is transparent at the edge (an expired/missing access cookie with a valid refresh cookie rotates on any session route, honoring grace/device/revocation rules).
- Access and refresh verification require the token kid to match the family's stored signing key. Rotation re-keys every non-revoked family to the new kid (re-deriving its refresh hash) in the same transaction, so tokens signed with a retired kid are rejected; audit records `key_rotated` with key ids and rekeyed count.
- Session management and audit (list/revoke families, view device/signal history, key rotation with key ids) extends the same auth manager, never a parallel store.

### Request guard <!-- id: ddecr_access.12 -->

- Unsafe methods require same-origin `Origin`/`Referer` when present; mismatches reject before routing.
- Resolve account -> authenticate -> step-up check -> open/pin the account's space -> handle; paths address ids only within that space. No route reads another space's data.
- A client is loopback only when its address is a loopback IP and the request `Host` is `localhost`, `*.localhost`, or a loopback IP, so a DNS-rebound website gets no local trust. Behind a trusted proxy the address is the rightmost `X-Forwarded-For` entry that is not itself a trusted proxy; entries to its left are the client's own claim. Auto-enter needs `Sec-Fetch-Site` to be absent, `same-origin` or `none`, and any `Origin`/`Referer` to name this server, so neither a website nor a page on another local port signs in. A proxy that sends no forwarded headers and rewrites `Host` to loopback looks like a local user, so set a password before putting any proxy in front. The built-in Tailscale switch trusts loopback only while it is on (home-access.md (ddecr_access.21)). Clients on this machine and home clients (next point) auto-enter only the sole active passwordless admin through a normal session family and cookies (on `GET /auth/status` only; every other route answers 401 without a session); passworded accounts and multi-account installs use explicit credentials; auto-enter is explicit auto-login behavior, not a fallback auth path. Logout revokes the family and the next status request re-enters; the UI hides Log out while `login_required` is false.
- **Home clients** (`fromHome` in `httpapi/server.go`): without a password every device in the home network is signed in, because the user decides how open their app is; the setup page, Server > Other devices and the setup questions warn about it. A client counts when its address is private or link-local, or a VPN address (`100.64.0.0/10`) that came in through the VPN, and the request `Host` cannot belong to a website: an IP address of such a network, a name without a dot, `.local`, `.lan`, `.internal`, or any name over HTTPS. Forwarded headers count only from a trusted proxy, and a trusted proxy that does not name its client proves nothing. So the internet stays out through a forwarded port, a tunnel, or a trusted proxy that names its clients, and gets the page that says where to set a password. Two setups hide where a visitor came from: a proxy that sends no forwarded headers and rewrites `Host` to a home address, and a router or container network that replaces the visitor's address with a private one (a forged `Host` then passes). Set a password before opening the app to the internet in any way. The password can be removed only from this machine or the home network.
- **Updates end sessions:** at start, after system migrations and once it holds its address but before it answers, the server compares its build (hash of the executable, read once per process, and of the default UI's `index.html`) with the last one it recorded (`server_updated` audit event, written in the same transaction). A different build revokes every session family, so all clients sign in again; the same build restarting keeps them. A profile migrates when its first request opens it, and requests wait for that. Applying a restored backup also ends every session in it and records a `backup_restored` audit event; its id is the `restore_id` that `GET /auth/status` gives signed-in callers, so a client can tell a restore from any other end of its session.
- **Log out after inactivity** (`auth/idle.go`): an account with a password may set 5 minutes to 7 days, 0 is off. The browser logs out on time and cleans up after itself. The server ends a session 2 minutes later, for a browser that was closed or asleep: at the next request, and by a check each minute that also ends its streams. Only use that a window reports counts, because an open window syncs by itself. The audit event `logout` carries the reason `inactive`. Work under way goes on. Changing the limit starts the time again for every session.
- **Copies in the browser:** answers of the API are `no-store`. Chat pictures, gallery pictures and speech may be kept but are checked on every use (`private, no-cache` with an ETag), so without a session they are not shown. Logout also sends `Clear-Site-Data: "cache"`.
- **Retention:** each new sign-in drops sessions past their refresh time and audit events older than a year (the build and restore records stay).
- Login, setup, and step-up routes are the only space-less app exceptions; a public picture link opens its owner's space for that one picture (images-media.md (ddecr_media.4)); step-up never opens/pins the profile space so it works even when the space cannot open.
- Space-open failure (corrupt/newer DB, bootstrap, secret key) maps to typed `503 busy` instead of `500`.

refs: server/internal/auth/idle.go, server/internal/httpapi/server.go

### Spaces <!-- id: ddecr_access.13 -->

- One profile space per account: one storage manager, one notify bus, one manager stack; lazy open, idle close (skips busy spaces and job-pinned spaces).
- Request handling pins the space (`BeginUse`/`EndUse`) and async jobs pin it for their lifetime (including startup/settlement); closing and deletion wait for active requests and jobs.
- Deletion is ordered and serialized: validate/reserve (refuse busy/active jobs), close handles (close failure leaves files), commit the auth delete, then remove files; a failed commit/revision conflict leaves files and account intact while reserved starts report busy.

### Secrets <!-- id: ddecr_access.14 -->

- Per-profile AES-256-GCM with a random nonce per secret and a per-profile 32-byte key file (`0600`, auto-created; existing files with group/other permission bits are rejected). GCM AAD binds the secret name and account label so moved/tampered ciphertext fails explicitly. A missing or wrong key, or ciphertext without that AAD, is an explicit decrypt error, never garbage.
- Secret listings expose name/account metadata only; plaintext is write-only. Deleting a secret is blocked while any API or connection references it.
- ChatGPT sign-ins are secrets under the reserved prefix `chatgpt:`; no secret route lists or changes them (chatgpt-plan.md (ddecr_providers.17)).
- System secrets (the DNS token of home access (ddecr_access.21)) use the same encryption with the key file `App_Core.secret.key` beside the system database.
- A stored key leaves the server in readable form in one case: the profile file, when the user ticks API keys there and enters the account password (profile file (ddecr_library.5)).
- Backups include the session signing key, the system and profile secret keys, and the HTTPS certificate keys; connection export/import carries secret references/accounts only and reports unresolved references.

### Outbound page and image reads <!-- id: ddecr_access.15 -->

- `internal/webfetch` is the one client for addresses chosen by a user, a page, or a provider result: guided pages and picture result links. Provider API calls use the provider transport.
- Only http/https without credentials. The address is checked on the socket about to connect, after name resolution and again for every redirect (at most 5): loopback, private, link-local, carrier NAT, multicast, unspecified, reserved, documentation, and IPv6 forms that wrap an IPv4 address are refused. Proxies are bypassed. Picture results may be local only when the provider API itself is.
- Pages: 20 s, 4 MB, HTML or plain text, 40,000 characters kept. Scripts, navigation, footnotes, and text hidden from visitors are dropped; the result is plain text and never rendered as HTML. Errors name the reason and never quote the site.

refs: server/internal/webfetch/

### Pictures in message text <!-- id: ddecr_access.16 -->

- A card, an imported chat or a reply can name a picture at any address. Loading it tells that address when the message is read and from where, so the browser requests nothing outside the app's own origin before `chat.internet_pictures` or the user allows it: `ask` (default), `always`, `never`. Addresses in the home network count as outside.
- The address stands in place of the picture. Show allows that one address in this window until it is reloaded; Always in this chat sets the chat's own setting. An allowed picture is requested without a referrer.
- A chat file cannot bring this permission: an import leaves the key out and the chat starts with the profile's choice.
- Message text is the only such place. Card layouts know a fixed list of tags and classes and no other attribute ([extensions](../../server/docs/extensions.md)), and avatars, expressions, backgrounds and state pictures are the app's own files.

### Admin and controls <!-- id: ddecr_access.17 -->

- Admin endpoints own user management (account PATCH promotes/demotes under the last-active-admin and self-change guards), backups (list/create/delete/stage-restore/apply-restore/cancel-restore, live database sizes and integrity), and system config changes. System config effects are classified: server listen, auth policy values (captured when the auth manager opens), trusted-proxy policy, and companion config record restart-required reasons on the status owner; `http.max_body_bytes` and compression policy apply live. Trusted-proxy entries validate inside the config patch transaction. Account delete validates preflight then runs space delete ordered around the auth transaction; deleting other accounts and clearing the sole password derives single-user auto-login state again.
- Account overview: `GET /admin/account-stats` (last active, live sessions, chats, bytes of media files; the limit is on the account, media-limit.md (ddecr_media.10)), `GET /admin/accounts/{id}/usage` (usage totals) and `GET /admin/load` (processor, memory and free disk of the server process; online, running and waiting work per account). They answer counts and sizes only, never a name, text or key from another account's space, and reading them creates no space. Last active comes from sign-ins and session renewals, so it is exact to one access-token lifetime. Processor time only grows; the client takes the share between two readings.
- `POST /admin/accounts/{id}/sign-out` revokes every session family of one account (audit `sessions_revoked`, reason `admin_sign_out`). The acting admin's own current session stays. A reply under way still finishes.
- Deactivating stops the account's running and waiting work. Deleting signs the account out, stops its work, and waits up to 10 seconds for its space to be free before it removes the files; the audit keeps the username.
- An open stream belongs to its session: revoking a session by any route ends its streams at once, so an open window goes to the sign-in page instead of reading on.
- Admin control actions (restart, listening on the saved address, kick-all sessions, companion control) share the system-config/status owner and never create parallel state; restart closes WAL and database handles cleanly.
- Provider error text is visible to the sole account of a single-user install and to active admins of a shared one; other accounts see the status summary only. The rule (`auth.MayViewProviderText`) reads the account rows at each failure and denies on any doubt.
- Audit records auth/security events in `auth_audit` with non-secret metadata only (ids, flags, IP prefixes, key ids, config keys/revision, backup/control names, not values); events include `password_cleared`, actor password set during account creation, invitation lifecycle, and admin security operations (system config patch, backup create/delete/stage-restore, restart/relisten, companion control); audit writes are best-effort and never fail or roll back the security action.

### Invariants <!-- id: ddecr_access.18 -->

- No password, token plaintext, or secret plaintext is ever stored or logged; the setup code is the one value meant to be read from the log.
- One transaction covers rotation, invitation acceptance, password change plus family revocation, and account deletion ordering.
- Every app request has exactly one resolved space; isolation is enforced at the edge, not by domain managers.
- Wrong, expired, or stale credentials return typed errors; no fallback auth path (auto-enter for the sole active passwordless admin is explicit derived-state behavior, not a fallback).

### Failure modes <!-- id: ddecr_access.19 -->

- Malformed/expired token -> 401; mismatched device/origin -> 403; step-up required -> 403 with code; throttled (login/step-up/password change/clear/invitation acceptance) -> 429 with retry-after; lockout/self guard/clear-password conflict -> 409.
- Space busy on delete/active jobs -> conflict/busy; space open failure -> 503; space close failure refuses without removing files; cleanup failure after account delete reports an error.
- Missing or corrupt key file -> explicit decrypt failure; restore with a newer schema is rejected before swap.

### Future hooks <!-- id: ddecr_access.20 -->

- 1.0 gates: backup/restore, migrations, previous-format import become compatibility contracts.
- Single-user variants of admin/banner visibility use the same account/space manager.

## Home access: HTTPS for other devices <!-- id: ddecr_access.21 -->

**Purpose.** Open the app from a phone, tablet, or another computer over an address browsers trust, without a separate proxy, a certificate to install, or a port opened to the internet. Optional; the plain HTTP listener never depends on it.

refs: server/internal/homeaccess/

### Two ways <!-- id: ddecr_access.22 -->

| Way | Name and certificate | Reaches |
|---|---|---|
| Own name | DuckDNS, Cloudflare, or deSEC name; Let's Encrypt certificate; own HTTPS listener | home network, Tailscale, or another address the user names |
| Tailscale button | `*.ts.net` name and certificate from Tailscale Serve, proxied to the plain listener | devices signed in to the user's Tailscale |

- The name is public DNS holding a private address, so devices need no DNS setup of their own. The certificate is proven with a DNS record (DNS-01), so Let's Encrypt never connects to this computer.
- Providers stay few: DuckDNS for people without a domain, Cloudflare for people with one, deSEC as the non-commercial choice for an own domain (its free `dedyn.io` names take no sign-ups). A new provider is one entry in `dns.go` plus its texts in the UI.

refs: server/internal/homeaccess/dns.go

### Ownership <!-- id: ddecr_access.23 -->

| Concern | Owner |
|---|---|
| Settings row `home_access`, tokens (system `secret`, key file `App_Core.secret.key`) | `homeaccess.Manager`, only writer |
| DNS record, certificate, HTTPS listener, Tailscale Serve switch | `homeaccess.Manager` |
| Certificates and their keys | CertMagic, in `<data>/https/` |
| Requests on the HTTPS listener | the same handler and limits as the plain listener |
| Routes `/admin/home-access*` | admin only; `home_access_changed` audit event |

### Flow <!-- id: ddecr_access.24 -->

- Turn on: validate -> take the port -> look at the existing record -> write the record -> save -> get the certificate in the background. A refused step changes nothing that was running.
- Every minute the address is read again; a changed address moves the listener and updates the record. A certificate is stored, reused at restart, and renewed by itself.
- The name is looked up on this network and in public DNS, which tells "not there yet" (`waiting`) from "the router hides private addresses" (`blocked`, DNS rebinding protection).
- `CHRONICLES_ACME_DIRECTORY` replaces Let's Encrypt with another ACME directory, such as its staging one, for trials.

### Invariants <!-- id: ddecr_access.25 -->

- Plain HTTP keeps its address, port, and behavior whatever happens here.
- The listener binds the chosen address only. All addresses are used only when the user names an address this machine does not have (a container or a forwarding host).
- Without an account password, devices in the home network and the user's Tailscale are signed in by themselves, and the page warns about it (security (ddecr_access.9)).
- A name that points somewhere else is replaced only after the user confirms (409 with `current.address`, then `replace`).
- Tokens are write-only: never returned, never logged, and removed from provider errors. Saving one provider drops the tokens of the others.
- Tailscale Serve never replaces another program's page, and only the app's own Serve entry is turned off. Loopback counts as a trusted proxy only while it is on.
- The UI says that certificate names are published in public logs.

### Failure modes <!-- id: ddecr_access.26 -->

- Port in use, wrong token, unknown zone -> error on save that names the fix.
- No certificate (DNS or Let's Encrypt refuses) -> state `certificate` with the reason; CertMagic retries with growing pauses. A valid stored certificate stays in use while renewal fails.
- No address for the mode (network off, Tailscale off) -> state `problem`; the next minute tries again.
- Name blocked by the router -> the UI names the fix: allow the name in the router, or use Tailscale.
- Tailscale missing, signed out, or waiting for consent -> its own state with the link to follow.

### Future hooks <!-- id: ddecr_access.27 -->

- IPv6 addresses; more providers; DNS-PERSIST-01, once Let's Encrypt offers it, would let a certificate renew without a stored token.

## Static UI host (theme folders) <!-- id: ddecr_access.28 -->

**Purpose.** A generic static file host for built UI theme folders: each is served at `/<theme>/...` with direct file access and standard index resolution, and the bare address leads to the one the account chose. The server knows folder names and generic file rules, never UI routes, frameworks, or implementation.

refs: server/internal/statichost/

### Rules <!-- id: ddecr_access.29 -->

- **Themes root:** server config points at one directory containing theme folders (packaged as `themes/<theme>/`). A folder with an `index.html` and a URL-safe name is an installed UI, found by reading the directory at each use: a copied folder counts at once, without a restart. The shipped one (`nuxtui`, named only in `cmd/chronicles`) is always available.
- **One address per UI:** `/<theme>/...` serves that folder and nothing else; no UI is served at `/`. So a UI has the same address whoever opens it, a bookmark stays in its UI, and `/nuxtui/` opens the shipped one whatever is chosen: the way out of a broken UI.
- **The bare address leads to a UI:** an HTML navigation outside every theme folder gets a 302 to the same path and query under the landing UI. The target lies in an existing folder, where nothing redirects, so it cannot loop.
  - Signed in: the account's own choice.
  - Not signed in: the start UI, with `landing=1` added to the query. The UI takes the mark off, and after the login it goes on to the account's own UI (`landing` of `GET /uis`). A UI opened at its own address has no mark and stays.
- **Choice:** `account.ui` holds the choice of an account (`PUT /account/ui`), so every UI can offer it through the API. Empty means the start UI.
  - `ui.start` (system config) shows the login page and is copied into a new account. `-default-theme` / `CHRONICLES_DEFAULT_THEME` replaces it, and `GET /uis` says so (`start_fixed`).
  - `ui.hidden` takes UIs off the choice for accounts. It does not close their address: the files hold nothing secret, and access is decided by the API.
  - A single account has the server to itself: its choice is also written to `ui.start`, and `ui.hidden` is cleared and ignored.
- **Unusable folders:** a UI whose entry page asks for files of another address (`address`: built for a folder of another name), or whose name is a first segment of the API (`name`), cannot be chosen; administrators see the reason.
- **API first:** unknown API paths, wrong-method API requests, and served static-asset/unsafe requests keep JSON error behavior. Browser HTML navigations (GET/HEAD, non-asset path, Accept explicitly accepting `text/html` with q>0) go to the static host before API route lookup, so opening a UI page whose path shares an API segment works.
- **Direct file access + index:** request paths map directly to files under the theme folder; GET/HEAD only (others 405); reject traversal (`.`, `..`, backslash, NUL); no directory listings; a missing themes root returns a clear non-200 message naming the path.
- **Optional generic HTML fallback:** when enabled, a non-asset navigation request accepting `text/html` serves the theme's root `index.html`; a non-asset path is any path whose final segment has no served static-file extension (`.html`, `.js`, `.css`, `.json`, `.map`, worker, image, font, `.ico`, `.wasm`, `.txt`, `.xml`, `.webmanifest`) and is not under `assets/`, so dotted route ids such as `chat.party` fall back normally. A missing asset returns 404 and never the index. Static-only mode disables fallback. No UI route table is known.
- **Assets are real files:** scripts, modules, workers, and metadata are served at their real same-origin paths with correct MIME types; never inlined or rewritten (no blob/data URL). A UI is therefore built for the address `/<theme>/`.
- **Cache:** `index.html` and unhashed metadata are `no-cache`; the worker entry `assets/worker.js` is always `no-cache` so browsers revalidate it across builds; hashed assets (hash >= 8 chars under assets) are `public, max-age=31536000, immutable`; everything else is `no-cache`. `no-cache` files carry a content-hash `ETag` and no `Last-Modified`, so revalidation follows the bytes even when a replaced bundle has older file dates. The redirect is `no-store`. HEAD mirrors GET.
- **No auth on static files:** loading a shell needs no session; API calls authenticate independently.

refs: server/cmd/chronicles/

### Ownership <!-- id: ddecr_access.30 -->

| Concern | Owner | Rule |
|---|---|---|
| Static mapping, list of folders, index, optional fallback, cache headers | `statichost` | generic; no UI project/framework/route knowledge |
| Landing, redirect, choice of an account | `httpapi/ui_routes.go` | reads the folders, `ui.*` settings and `account.ui` |
| Build outputs | UI projects (`ui/<theme>/` builds) collected under the themes root | installers and updates replace the shipped folder only |
| API routing precedence | httpapi router | API requests resolve API routes first (405 before static) |
| Security headers | edge middleware | applied to static responses too |
| Data a UI keeps in the browser | each UI | all UIs share one origin, so each names its storage and workers after its folder (blueprint (ddecr_uiinternals.1)) |

refs: server/internal/httpapi/ui_routes.go

### Invariants <!-- id: ddecr_access.31 -->

- The shipped UI is always choosable and always at its own address.
- Assets/workers/JSON never receive `index.html`; HTML navigation never receives a missing static asset; traversal/listings impossible.
- Adding, changing or removing a UI is a folder change, not a server code change; nothing outside the themes root is served.
- UIs share only the API contract (`/capabilities` etc.).

### Failure modes <!-- id: ddecr_access.32 -->

- Chosen UI gone, unusable or hidden -> the shipped UI opens and says so (`chosen` and `landing` of `GET /uis` differ). The choice stays stored, so putting the folder back is enough.
- Start UI (setting or start option) gone or unusable -> the shipped UI takes its place.
- Settings unreadable -> the shipped UI, with a line in the log.
- No usable UI at all, or missing themes root -> non-200 explanatory response naming the path; the API still runs.
- Missing served assets -> 404 in their theme; the server never substitutes content.
- Traversal attempt -> 400/404 rejection.

### Future hooks <!-- id: ddecr_access.33 -->

- UIs from others are installed by copying a folder. There is no upload in the browser: a UI can do everything its user can, so installing one is a step on the server's own disk.
- Version/feature handshake is the API `/capabilities` contract, not a static metadata file.

Guide for people: [own-ui](../../docs/own-ui.md).

## Problem report <!-- id: ddecr_access.34 -->

Purpose: let a user hand over what is needed to investigate a failure, to a person or an LLM, without giving away who they are or what they write. It is made by hand from what is already recorded.

refs: server/internal/report/

### Ownership <!-- id: ddecr_access.35 -->

- `internal/report` writes the text and removes what is private (`redact.go`). It is the only place that decides what may stay.
- `internal/httpapi/report_routes.go` gathers the input: the recorded calls (usage.md (ddecr_providers.24)), the connection and API, and every key, address and name that must not appear.
- The client shows the report, lets the user edit it, and copies or saves it.

refs: server/internal/httpapi/report_routes.go, server/internal/report/, server/internal/report/redact.go

### Guarantees <!-- id: ddecr_access.36 -->

- Nothing is stored or sent. `POST /report` answers the user who asked and has no other effect.
- What it is about: one recorded call (`call_id`), the newest calls of a job (`job_id`), the last call of a chat if it failed (`chat_id` alone, for a reply that failed before it began), or a connection or API alone. `problem` is the message the user saw.
- It holds the app version, the systems, the settings of the connection, and per call the model, result, timing, tokens, error and request.
- **Always left out**, also with texts included: keys and header values, addresses of the user's own (known services keep theirs), account and connection names, email addresses, and file paths except the file's name. Pictures and files show as their kind and size.
- **Left out unless the user includes texts** (`include_texts`): every text of a request, shown by its length, and the names of the chat, its characters and universes.
- Unknown means private: a text stays only if its field is on the list of technical fields. A new field of a provider or a workflow is therefore hidden until it is added there. This covers the prompts in a ComfyUI workflow.
- Error texts stay readable. What they repeat from the request, long quotes and story names are removed.
- The report says when a request or error text had expired, or when no call is recorded.

### Failure <!-- id: ddecr_access.37 -->

- A stored key that cannot be read fails the report, since it could not be looked for.
- Redaction cannot know everything a program writes into an error, so the client shows the report before it can be copied or saved.

### Not in it <!-- id: ddecr_access.38 -->

Log lines, traffic of picture programs beyond the request, and the program's own version. They belong to the debugging mode in the [backlog](../plans/backlog.md).

## The online file <!-- id: ddecr_access.39 -->

**Purpose.** Let what changes faster than the app reach it without an update: models tried for a job, and later the newest official release for each platform. One file in the public repository, read now and then.

refs: server/internal/online/

### The file <!-- id: ddecr_access.40 -->

[`server/defaults/online.json`](../../server/defaults/online.json) is both the shipped copy and the online source (its address on the `main` branch is `Source` in `internal/online`). Changing it on `main` is the whole publication.

| Section | Holds |
|---|---|
| `version` | Format number. The app leaves a file with another number alone, so raise it only when older apps must not read it. |
| `updated` | Date of the last change, `YYYY-MM-DD`. The copy with the later date counts; raise it with every change. |
| `models` | `name`, `where` (`local` or `provider`), `for` (`reword`, `summary`, `music`), `size` (file and the graphics card it was tried on), `note`, `link` (https) |
| `releases` | By platform: `version` (as in the root `VERSION` file, without `+<commit>`), `date`, `link`. Empty until there is an official release; nothing shows it yet. |

A model is listed only after somebody tried it for that job, and its note says what was seen. New sections and fields may be added at any time: the app skips what it does not know.

refs: server/defaults/online.json, server/internal/online/

### Guarantees <!-- id: ddecr_access.41 -->

- **It only informs.** The app shows names and notes as plain text. It never picks a model, changes a setting, or runs anything because of the file.
- **Nothing about the user is sent:** a plain download with a fixed app name, no version, no account.
- **Never in the way.** `GET /online` answers at once with the copy that is there. If it is older than a day, a new one is fetched behind the answer, so an app nobody looks at asks nothing.

### Ownership <!-- id: ddecr_access.42 -->

| Concern | Owner |
|---|---|
| Reading, daily download, kept copy (`cache/online.json` in the data folder) | `internal/online` |
| Download and whole-file replacement, shared with the model catalogs | `internal/webfile` |
| "Models tried for this" below a connection | UI `TriedModels.vue`: Rewording and Making music (Connections > Defaults), LLM method (Settings > Compression) |

refs: server/internal/online/, server/internal/webfile/, ui/nuxtui/src/components/settings/TriedModels.vue

### Failure modes <!-- id: ddecr_access.43 -->

- No internet, an error, or a file that does not parse -> the copy at hand stays, next try after an hour at the earliest.
- An updated app with a newer shipped copy -> the shipped copy counts until a later one is downloaded.
- No copy at all -> an empty list, and the UI shows nothing.
