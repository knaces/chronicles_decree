# Security: auth, spaces, secrets, admin

**Purpose.** Protect a single- or multi-user installation: authenticate accounts, isolate per-account spaces, guard state-changing requests, encrypt secrets at rest, and keep administration explicit. Enforcement lives at the HTTP edge and in the auth/space managers; domain managers assume a resolved space.

## Accounts and derived modes

- Modes are derived from account rows and never configured or stored: `multi` when more than one account row exists, else `single`. `auth.mode` config, `auth_state`, `auth_dormant`, and mode-switch endpoints are removed; system migration v4 drops the mode tables and clears any legacy `auth.mode` system-config override.
- `GET /auth/status` reports `mode`, `user_count` (account rows), `has_accounts`, `login_required` (`user_count > 1` or the sole account has a password), `auto_login` (sole active passwordless admin), `setup_allowed` (no accounts), `setup_code_required` (no accounts and the client is not loopback), `authenticated`, `account`, and `step_up_required` (a valid session family whose UA/IP-prefix signals drifted: authenticated stays false and account is null until step-up rebinds). The login system is required iff `login_required`; a passwordless account cannot log in.
- Setup creates the first active admin; the password is optional (blank creates a passwordless admin, non-empty enforces minimum length). A loopback client needs nothing else. Any other client, which includes a browser on the same machine that reaches a container through its published port, sends the setup code and must choose a password. The code is random (80 bits), made at each start, kept in memory, printed in the server log only while no account exists, compared in constant time, throttled per address, and useless once the first account exists. Loopback clients auto-enter the sole active passwordless admin through a normal session family and cookies (explicit derived auto-login, never a fallback); logout revokes it and the next `GET /auth/status` re-enters. The sole passwordless admin sets an initial password without a current one; signal-drift step-up is waived for passwordless auto-login sessions.
- Setup also takes the server settings chosen beside the account (`settings`, a system config patch). While no account exists, `GET /auth/status` carries `server`: the values now and what explains the choices (network address, data folder, operating system, whether an option fixes the address); an admin reads the same at `GET /admin/server-setup`. The data folder and network address are left out for a client on another machine. Order: setup code, password rules, settings, new address, account. An address other machines reach needs a password. An address that cannot be used is taken back and refused before an account exists.
- Passwords: PBKDF2-SHA256 with per-password salt and high iterations; minimum length; usernames trimmed, lowercased, unique case-insensitively. Admin-created active accounts require a password. Adding any account row (active or invited) while the acting admin has no password requires `actor_password`, set in the same transaction (audited) and revoking the actor's other session families while preserving the current family; an actor with a password must omit `actor_password`. Other-family revocation requires the actor's family id: the HTTP edge always supplies it from the resolved session, while a direct manager caller with an empty family id skips the revocation.
- Invitations: `invite=true` creates an inactive passwordless account; invitations target inactive passwordless accounts and require the acting admin to have a password. Acceptance atomically sets the password, activates the account, creates a session, and consumes the invite (one pending invite per account, 72h TTL, hashed token); acceptance rejects while another active account has no password.
- Lockout guards: at least one active admin always exists; the last active admin cannot be demoted, deactivated, or deleted. Only another active admin can change `is_admin`/`active` or delete an account; self role change, self deactivation, and self deletion are rejected. `clear_password` and `POST /account/password/clear` are allowed only when the target is the sole account row (the route requires the current password when set, audits `password_cleared`, and keeps the session).

## Sessions and tokens

- Access token: short-lived (15m), HttpOnly SameSite=Lax cookie (Secure on HTTPS). Refresh token: sliding 30d, signed envelope carrying family, user, device, generation, issued/expiry; only hashes are stored. Browsers share cookies between ports, so two installs on one host name sign each other out; give each its own host name.
- Rotation: refresh consumes the old token and writes the replacement pair in one transaction. Replay within the grace window (default 30s; `auth.refresh_grace_seconds=0` disables replay) returns the same winning refresh credential (server derives the winning envelope until grace expires); replay after grace or on device mismatch revokes the whole family.
- Device strictness is one rule: a missing device cookie on a device-bound family is a mismatch for both refresh and live access checks.
- Device mismatch is a hard `403 forbidden`. User-agent and IP-prefix are non-revoking risk signals: any session/admin request from a drifted family is rejected `403 step_up_required` until password step-up rebinds both signals (passwordless sole-admin auto-login waives drift; `/auth/step-up` is the only allow-drift session route).
- Verification throttling is one mechanism keyed by account+IP for login, step-up, password change, password clear, and invitation acceptance (prevents PBKDF2 CPU amplification); the in-memory map is pruned and hard-capped. Cookies clear together on logout, never on a refused request: its answer can arrive after a new sign-in (an update signs a passwordless install in while old requests are still under way) and would take that session's cookies. Rotation is transparent at the edge (an expired/missing access cookie with a valid refresh cookie rotates on any session route, honoring grace/device/revocation rules).
- Access and refresh verification require the token kid to match the family's stored signing key. Rotation re-keys every non-revoked family to the new kid (re-deriving its refresh hash) in the same transaction, so tokens signed with a retired kid are rejected; audit records `key_rotated` with key ids and rekeyed count.
- Session management and audit (list/revoke families, view device/signal history, key rotation with key ids) extends the same auth manager, never a parallel store.

## Request guard

- Unsafe methods require same-origin `Origin`/`Referer` when present; mismatches reject before routing.
- Resolve account -> authenticate -> step-up check -> open/pin the account's space -> handle; paths address ids only within that space. No route reads another space's data.
- A client is loopback only when its address is a loopback IP and the request `Host` is `localhost`, `*.localhost`, or a loopback IP, so a DNS-rebound website gets no local trust. Behind a trusted proxy the address is the rightmost `X-Forwarded-For` entry that is not itself a trusted proxy; entries to its left are the client's own claim. Auto-enter needs `Sec-Fetch-Site` to be absent, `same-origin` or `none`, and any `Origin`/`Referer` to name this server, so neither a website nor a page on another local port signs in. A proxy that sends no forwarded headers and rewrites `Host` to loopback looks like a local user, so set a password before putting any proxy in front. The built-in Tailscale switch needs that password and trusts loopback only while it is on ([home-access.md](home-access.md)). Loopback clients auto-enter only the sole active passwordless admin through a normal session family and cookies (on `GET /auth/status` only; every other route answers 401 without a session); passworded accounts and multi-account installs use explicit credentials; auto-enter is explicit auto-login behavior, not a fallback auth path. Logout revokes the family and the next status request re-enters; the UI hides Log out while `login_required` is false.
- **Updates end sessions:** at start, after system migrations and once it holds its address but before it answers, the server compares its build (hash of the executable, read once per process, and of the default UI's `index.html`) with the last one it recorded (`server_updated` audit event, written in the same transaction). A different build revokes every session family, so all clients sign in again; the same build restarting keeps them. A profile migrates when its first request opens it, and requests wait for that. Applying a restored backup also ends every session in it and records a `backup_restored` audit event; its id is the `restore_id` that `GET /auth/status` gives signed-in callers, so a client can tell a restore from any other end of its session.
- **Log out after inactivity** (`auth/idle.go`): an account with a password may set 5 minutes to 7 days, 0 is off. The browser logs out on time and cleans up after itself. The server ends a session 2 minutes later, for a browser that was closed or asleep: at the next request, and by a check each minute that also ends its streams. Only use that a window reports counts, because an open window syncs by itself. The audit event `logout` carries the reason `inactive`. Work under way goes on. Changing the limit starts the time again for every session.
- **Copies in the browser:** answers of the API are `no-store`. Chat pictures, gallery pictures and speech may be kept but are checked on every use (`private, no-cache` with an ETag), so without a session they are not shown. Logout also sends `Clear-Site-Data: "cache"`.
- **Retention:** each new sign-in drops sessions past their refresh time and audit events older than a year (the build and restore records stay).
- Login, setup, and step-up routes are the only space-less app exceptions; a public picture link opens its owner's space for that one picture ([images-media.md](images-media.md#public-links)); step-up never opens/pins the profile space so it works even when the space cannot open.
- Space-open failure (corrupt/newer DB, bootstrap, secret key) maps to typed `503 busy` instead of `500`.

## Spaces

- One profile space per account: one storage manager, one notify bus, one manager stack; lazy open, idle close (skips busy spaces and job-pinned spaces).
- Request handling pins the space (`BeginUse`/`EndUse`) and async jobs pin it for their lifetime (including startup/settlement); closing and deletion wait for active requests and jobs.
- Deletion is ordered and serialized: validate/reserve (refuse busy/active jobs), close handles (close failure leaves files), commit the auth delete, then remove files; a failed commit/revision conflict leaves files and account intact while reserved starts report busy.

## Secrets

- Per-profile AES-256-GCM with a random nonce per secret and a per-profile 32-byte key file (`0600`, auto-created; existing files with group/other permission bits are rejected). GCM AAD binds the secret name and account label so moved/tampered ciphertext fails explicitly. Missing, wrong, or legacy no-AAD key/ciphertext is an explicit decrypt error, never garbage (pre-1.0 reset).
- Secret listings expose name/account metadata only; plaintext is write-only. Deleting a secret is blocked while any API or connection references it.
- ChatGPT sign-ins are secrets under the reserved prefix `chatgpt:`; no secret route lists or changes them ([chatgpt-plan.md](chatgpt-plan.md)).
- System secrets (the DNS token of [home access](home-access.md)) use the same encryption with the key file `App_Core.secret.key` beside the system database.
- A stored key leaves the server in readable form in one case: the profile file, when the user ticks API keys there and enters the account password ([profile file](libraries-sharing.md#profile-file)).
- Backups include the session signing key, the system and profile secret keys, and the HTTPS certificate keys; connection export/import carries secret references/accounts only and reports unresolved references.

## Outbound page and image reads

- `internal/webfetch` is the one client for addresses chosen by a user, a page, or a provider result: guided pages and picture result links. Provider API calls use the provider transport.
- Only http/https without credentials. The address is checked on the socket about to connect, after name resolution and again for every redirect (at most 5): loopback, private, link-local, carrier NAT, multicast, unspecified, reserved, documentation, and IPv6 forms that wrap an IPv4 address are refused. Proxies are bypassed. Picture results may be local only when the provider API itself is.
- Pages: 20 s, 4 MB, HTML or plain text, 40,000 characters kept. Scripts, navigation, footnotes, and text hidden from visitors are dropped; the result is plain text and never rendered as HTML. Errors name the reason and never quote the site.

## Pictures in message text

- A card, an imported chat or a reply can name a picture at any address. Loading it tells that address when the message is read and from where, so the browser requests nothing outside the app's own origin before `chat.internet_pictures` or the user allows it: `ask` (default), `always`, `never`. Addresses in the home network count as outside.
- The address stands in place of the picture. Show allows that one address in this window until it is reloaded; Always in this chat sets the chat's own setting. An allowed picture is requested without a referrer.
- A chat file cannot bring this permission: an import leaves the key out and the chat starts with the profile's choice.
- Message text is the only such place. Card layouts know a fixed list of tags and classes and no other attribute ([extensions](extensions.md)), and avatars, expressions, backgrounds and state pictures are the app's own files.

## Admin and controls

- Admin endpoints own user management (account PATCH promotes/demotes under the last-active-admin and self-change guards), backups (list/create/delete/stage-restore/apply-restore/cancel-restore, live database sizes and integrity), and system config changes. System config effects are classified: server listen, auth policy values (captured when the auth manager opens), trusted-proxy policy, and companion config record restart-required reasons on the status owner; `http.max_body_bytes` and compression policy apply live. Trusted-proxy entries validate inside the config patch transaction. Account delete validates preflight then runs space delete ordered around the auth transaction; deleting other accounts and clearing the sole password derives single-user auto-login state again.
- Account overview: `GET /admin/account-stats` (last active, live sessions, chats, bytes on disk), `GET /admin/accounts/{id}/usage` (usage totals) and `GET /admin/load` (processor, memory and free disk of the server process; online, running and waiting work per account). They answer counts and sizes only, never a name, text or key from another account's space, and reading them creates no space. Last active comes from sign-ins and session renewals, so it is exact to one access-token lifetime. Processor time only grows; the client takes the share between two readings.
- `POST /admin/accounts/{id}/sign-out` revokes every session family of one account (audit `sessions_revoked`, reason `admin_sign_out`). The acting admin's own current session stays. A reply under way still finishes.
- Deactivating stops the account's running and waiting work. Deleting signs the account out, stops its work, and waits up to 10 seconds for its space to be free before it removes the files; the audit keeps the username.
- An open stream belongs to its session: revoking a session by any route ends its streams at once, so an open window goes to the sign-in page instead of reading on.
- Admin control actions (restart, listening on the saved address, kick-all sessions, companion control) share the system-config/status owner and never create parallel state; restart closes WAL and database handles cleanly.
- Provider error text is visible to the sole account of a single-user install and to active admins of a shared one; other accounts see the status summary only. The rule (`auth.MayViewProviderText`) reads the account rows at each failure and denies on any doubt.
- Audit records auth/security events in `auth_audit` with non-secret metadata only (ids, flags, IP prefixes, key ids, config keys/revision, backup/control names, not values); events include `password_cleared`, actor password set during account creation, invitation lifecycle, and admin security operations (system config patch, backup create/delete/stage-restore, restart/relisten, companion control); audit writes are best-effort and never fail or roll back the security action.

## Invariants

- No password, token plaintext, or secret plaintext is ever stored or logged; the setup code is the one value meant to be read from the log.
- One transaction covers rotation, invitation acceptance, password change plus family revocation, and account deletion ordering.
- Every app request has exactly one resolved space; isolation is enforced at the edge, not by domain managers.
- Wrong, expired, or stale credentials return typed errors; no fallback auth path (loopback auto-enter for the sole active passwordless admin is explicit derived-state behavior, not a fallback).

## Failure modes

- Malformed/expired token -> 401; mismatched device/origin -> 403; step-up required -> 403 with code; throttled (login/step-up/password change/clear/invitation acceptance) -> 429 with retry-after; lockout/self guard/clear-password conflict -> 409.
- Space busy on delete/active jobs -> conflict/busy; space open failure -> 503; space close failure refuses without removing files; cleanup failure after account delete reports an error.
- Missing or corrupt key file -> explicit decrypt failure; restore with a newer schema is rejected before swap.

## Future hooks

- 1.0 gates: backup/restore, migrations, previous-format import become compatibility contracts.
- Single-user variants of admin/banner visibility use the same account/space manager.
