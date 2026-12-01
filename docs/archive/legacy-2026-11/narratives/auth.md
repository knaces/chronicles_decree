# Auth and Profiles

> **Legacy narrative (fold pending).** The canonical page is
> [subsystems/security.md](subsystems/security.md). Fold this page into it at
> its verification pass (D-154).

The server is local-first with an optional multiuser login layer. Profiles are
fully separated spaces; users cannot read another profile's libraries or chats.

## Layout

```
data/
  App_Core.db                  # global: users, auth_session/auth_token, invitations, system_config
  users/<id>/
    profile.db                 # profile, api/connections, secret, promptbook,
                               # characters, user lorebooks, config
    secret.key
    universes/<Name>/          # private universes
    characters/<slug>/         # character image galleries
    Chat_<ID>.db
    images/<chatID>/
  shared/                      # cross-profile bundles + notes
```

Global `defaults/universe` folders are read-only universes; a private universe
with the same name overrides a template.

## Modes

`system_config.auth.mode`:

- `single` — user 1 with no password opens directly (autologin). If user 1 has
  a password, the login screen is required.
- `multi` — login required; every account needs a password and a session cookie
  authorizes API calls.

First run is protected by a loopback-only setup screen. It creates the first
admin account, an empty `users/1/` space, and the selected mode. Single mode
allows an empty password; multiuser requires one. There is no legacy upgrade
path. Pre-auth data is deleted and recreated for a clean start only while the
development-only `app.debug.reset_pre_auth` setting is true (the shipped
default); with it false, startup reports the offending directory and exits
instead of deleting anything. Set it to false before a release.

There is no fixed primary-account protection. User 1 is normally the first
admin, but accounts can be promoted/demoted as long as **at least one active
admin** remains. Pending/passwordless admins do not count. In single mode the
implicit user 1 cannot be demoted or deleted until the server switches to
multiuser; otherwise there would be no account that single mode can authenticate.

## Accounts and sessions

- Usernames are case-insensitive and unique.
- Passwords are PBKDF2-SHA256 (600k iterations) with per-password salt.
- Sessions are login families (`auth_session`) with hashed access/refresh token
  rows (`auth_token`); only SHA-256 hashes are stored.
- Cookies: `chronicles_session` is a 15-minute opaque access token;
  `chronicles_refresh` is a 30-day signed envelope
  (`v1.payload.hmac`, HMAC-SHA256 over family/account/device/generation/
  issued/expiry with `<data>/session.key`). Both are HttpOnly, SameSite=Lax,
  and `Secure` behind TLS or `X-Forwarded-Proto: https`.
- Refresh rotates on every use. A parallel request inside a 30-second grace
  window receives only a new access token; reuse after that revokes the whole
  family. Expired access tokens refresh transparently on any authenticated
  request; `POST /auth/refresh` is the explicit rotation path.
- Each family stores a hashed `chronicles_device` cookie plus hashed UA and a
  coarse IP prefix (`/24` v4, `/64` v6). A mismatch marks the session
  `device-changed`/`ua-changed`/`ip-changed`; reads stay available, unsafe
  requests answer 403 `step_up_required`, and `POST /auth/step-up` verifies the
  password and rebinds the baseline. The sessions list shows the risk.
- Login is rate-limited per username + client IP; invite acceptance is
  rate-limited per client IP; mutating requests check same-origin headers.
- Logout revokes the family through either token. Passworded routes return 401
  with `authentication required`.
- `GET /account/sessions`, `DELETE /account/sessions/{id}`, and
  `POST /account/sessions/revoke-others` expose safe family metadata only.
- `POST /account/password` sets, changes, or clears the current account password.
  Clearing is single-mode only and restores autologin.

## Invitations

- Admin-only `POST /users/invite` creates a passwordless pending account and a
  single-use invite; `POST /users/{id}/invite` reissues for a pending account.
- Invite tokens are hashed at rest and expire after 72 hours.
- `GET /auth/invite?token=...` validates; `POST /auth/accept-invite` sets the
  password, consumes the invite, creates the profile space, and starts a session.
- Pending accounts cannot log in.
- Invites are multiuser-only. Pending invites must be accepted or canceled before
  switching back to single mode.
- Invite links are copied manually; there is no email delivery.

## Access model

- Every normal request resolves the user from the session and binds that
  profile's space. There are no user IDs in normal profile/library/chat routes.
- Chats, promptbooks, characters, user lorebooks, APIs, connections, and secrets
  are private to the space.
- **Admin** role:
  - list/add/invite/delete accounts and reset passwords from the Users screen
  - change system settings (listen/port, auth mode)
  - never reads another account's profile or library through the API
- **User** role:
  - own profile, libraries, connections, secrets, and chats
  - own password and sessions
  - public shared folder read/write, plus the profile-private shared folder
- Invite links are copied manually; there is no email delivery.
- Deleting an account closes its space and removes the entire
  `users/<id>/` directory.

## LAN

- Default bind is `127.0.0.1`.
- Use `-listen 0.0.0.0:8080` or `-port` plus the configured host for LAN.
- TLS is optional and built in: pass `-tls-cert`/`-tls-key` (or
  `CHRONICLES_TLS_CERT`/`CHRONICLES_TLS_KEY`) to serve HTTPS. Without them the
  server is plain HTTP; an `https://` URL then fails with
  `SSL_ERROR_RX_RECORD_TOO_LONG`. Put a trusted tunnel/VPN in front for remote
  access either way; login is the application boundary, not a replacement for
  transport security.
- System settings can store listen/port/auth-mode changes; they apply on restart.
- `-listen` and `-port` cannot be combined.

## Backup

Use `scripts/backup.ps1` / `backup.sh` or:

```bash
cd server
go run ./cmd/dbtool -data ../data -check
go run ./cmd/dbtool -data ../data -out ../backups/latest
```

`dbtool` runs `PRAGMA integrity_check` and records schema versions; backups use
`VACUUM INTO` for each DB and copy per-profile keys, universes, character
galleries, images, and the shared folders. Profiles are never merged.

Admins can also run the same backup from **Settings → Backup**
(`GET/POST/DELETE /system/backups`, download, and stage-restore). A staged
restore stays live until the next server start, which then swaps `App_Core.db`,
`users/`, and `shared/` and rolls back on failure.

## Deferred

- invitation emails
- primary/owner transfer beyond last-admin protection
- per-profile public folders
- automatic certificate provisioning/ACME (manual `-tls-cert`/`-tls-key` is built in)
- scheduled/automatic backups (snapshots are created on demand)
