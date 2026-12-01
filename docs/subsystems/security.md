# Security

## Status

current

## Scope

Account and session lifecycle, auth modes, profile-space isolation, setup, invitations, and administrator protections.
Route wiring, cookies, and same-origin enforcement are described in [http.md](http.md).

## Owners

`auth` (accounts, sessions, invitations, mode) and `bootstrap` (first-run system store).

## Overview

`App_Core.db` holds identity, sessions, invites, and system config; each account owns one isolated profile space under `users/<id>/`, enforced by `space` (owner: [data.md](data.md)).
Every request resolves an account, opens that account's space, and routes only to managers bound to it.
Ids from a path are looked up inside that space; they never select another account's data.

## Precedence

`auth.mode` comes from `system_config` and defaults to `single`; multiuser requires every account to have a password.
Default bind is loopback; remote exposure is a deliberate operator choice, not the product default.
Request identity: single mode with a passwordless user 1 autologs in; otherwise the access cookie must resolve, or the refresh cookie rotates a new pair.
Admin status comes from the account role; the last active admin cannot be demoted or deleted.
Setup is available only while no account exists and only from loopback.

## Ownership

| State | Owner | Contract |
|---|---|---|
| Accounts, roles, passwords | `auth.Manager` + `storage.SystemStore` | lowercase unique username, PBKDF2-SHA256 hash |
| Sessions and tokens | `auth.Manager` + system tables | access hash, refresh envelope plus hash, generation, device binding |
| Auth mode | `auth.Manager` | `single` or `multi`, stored in `system_config` |
| Invitations | `auth.Manager` | one pending invite per passwordless account, 72h TTL |
| Profile space | `space.Manager` | one directory, one `storage.Manager`, one `notify.Bus` per account |
| Bootstrap | `bootstrap.PrepareWithOptions` | opens the system tier and cleans expired sessions/invites |

## Invariants

- Passwords: PBKDF2-SHA256, 600,000 iterations, 32-byte key, minimum 8 characters; usernames are trimmed, lowercased, and unique with `COLLATE NOCASE`.
- Access tokens live 15 minutes; refresh tokens live 30 days and slide on rotation; only hashes are stored.
- Refresh rotation is atomic: consume the old token and write the replacement in one storage transaction; a 30s grace replay returns an access token only.
- Reuse of a consumed refresh token outside the grace window revokes the family; a device mismatch on the refresh envelope fails authentication.
- The refresh envelope is HMAC-SHA256 signed with `<data>/session.key`; the key is 32 bytes and is included in backups.
- Cookies are `HttpOnly`, `SameSite=Lax`, and `Secure` when the request is HTTPS; access and refresh cookies are cleared together on logout.
- Unsafe requests with an `Origin`/`Referer` must match the host; absent headers pass for non-browser clients; login is throttled at five failures per username plus IP in ten minutes with a capped attempt map.
- Device, user-agent, and IP changes are risk signals, not logouts; an unsafe request stays blocked until a password step-up re-binds the signals.
- Admin role changes and deletes protect the last active admin; the single-mode account cannot be demoted or deleted until multiuser is enabled.
- Account deletion removes the account first, then the profile space; a failed space delete leaves orphan files and reports the failure.
- Admin password reset revokes every session family for that account.

## Interface

- `/auth/status`, `/auth/setup`, `/auth/login`, `/auth/logout`, `/auth/refresh`, `/auth/step-up`, `/auth/invite`, `/auth/accept-invite`.
- `/users` admin CRUD plus invite/password routes; `/account/password`, `/account/sessions`, `/account/sessions/{id}`, and `/account/sessions/revoke-others`; `/system` reads and writes auth mode, listen, and port.
- `auth.Mode` / `SetMode`, `Create` / `CreateBootstrap` / `CreatePending`, `Authenticate`, `NewSessionTokens`, `ResolveSession`, `RefreshSession`, `RevokeSession`, `CreateInvitation`, `AcceptInvitation`.

## Failure modes

- Setup from a non-loopback address -> `403`; setup after the first account -> `409`.
- Invalid credentials, expired sessions, and failed refresh -> `401` without leaking which check failed.
- A risky session gets `403 step_up_required` on unsafe methods; reads and logout remain available.
- Deleting the current account -> `409`; deleting or demoting the last active admin -> `409` or `auth.ErrLastAdmin`.
- Invites require multiuser mode; an expired, used, or unknown invite -> `404`.
- Known limitations (`D-117`): step-up and password routes are not login-throttled, a self password change revokes other families only when `revoke_others` is set, a missing device cookie is not treated as a mismatch, and the 30s refresh overlap returns only an access token.
