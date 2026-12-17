# Security: auth, spaces, secrets, admin

**Purpose.** Protect a single- or multi-user installation: authenticate accounts, isolate per-account spaces, guard state-changing requests, encrypt secrets at rest, and keep administration explicit. Enforcement lives at the HTTP edge and in the auth/space managers; domain managers assume a resolved space.

## Accounts and modes

- Modes: `single` (default) and `multi`, resolved live from `auth.mode`. Single: first setup accepts a username with optional password and creates/designates the admin in `auth_state`; only that designated account authenticates (other accounts stay dormant; login/invitation/session paths reject them); loopback clients auto-enter while that admin is passwordless; switching to `multi` requires account passwords via `CanSwitchToMulti` (no active passwordless account or pending invitation for an active account; dormant accounts excluded). Multi: switching to `single` requires `single_account_id` in the system-config patch naming an active admin, revokes other accounts' sessions, marks them dormant (`auth_dormant`), and keeps their data/pending invitations dormant; switching back `multi` clears dormancy and restores access; the last-active-admin invariant holds in both modes; promote/demote via account PATCH; the designated single admin cannot be demoted, deactivated, or deleted while single; passwordless single admin sets an initial password without a current one and signal-drift step-up is waived.
- Passwords: PBKDF2-SHA256 with per-password salt and high iterations; minimum length; usernames trimmed, lowercased, unique case-insensitively. First-account setup is loopback-only and only when no account exists; multi setup requires a password; multi accounts use passwords/invitations; invitations are limited to the designated admin in single mode.
- Invitations: one pending invite per passwordless account, 72h TTL, hashed token; acceptance atomically sets the password and consumes the invite.
- The last active admin cannot be demoted or deleted; an admin password reset revokes every session family.

## Sessions and tokens

- Access token: short-lived (15m), HttpOnly SameSite=Lax cookie (Secure on HTTPS). Refresh token: sliding 30d, signed envelope carrying family, user, device, generation, issued/expiry; only hashes are stored.
- Rotation: refresh consumes the old token and writes the replacement pair in one transaction. Replay within the grace window (default 30s; `auth.refresh_grace_seconds=0` disables replay) returns the same winning refresh credential (server derives the winning envelope until grace expires); replay after grace or on device mismatch revokes the whole family.
- Device strictness is one rule: a missing device cookie on a device-bound family is a mismatch for both refresh and live access checks.
- Signals (device, user-agent, IP prefix) are non-blocking risk verdicts; an unsafe request from a bound family without a current step-up is rejected `403 step_up_required` until password step-up rebinds.
- Verification throttling is one mechanism keyed by account+IP for login, step-up, password change, and invitation acceptance (prevents PBKDF2 CPU amplification); the in-memory map is pruned and hard-capped. Cookies clear together on logout; rotation is transparent at the edge (an expired/missing access cookie with a valid refresh cookie rotates on any session route, honoring grace/device/revocation rules).
- Access and refresh verification require the token kid to match the family's stored signing key. Rotation re-keys every non-revoked family to the new kid (re-deriving its refresh hash) in the same transaction, so tokens signed with a retired kid are rejected; audit records `key_rotated` with key ids and rekeyed count.
- Session management and audit (list/revoke families, view device/signal history, key rotation with key ids) extends the same auth manager, never a parallel store.

## Request guard

- Unsafe methods require same-origin `Origin`/`Referer` when present; mismatches reject before routing.
- Resolve account -> authenticate -> step-up check -> open/pin the account's space -> handle; paths address ids only within that space. No route reads another space's data.
- In `single` mode, loopback clients auto-enter as the designated passwordless admin through a normal session family and cookies (status and session/admin routes); passworded or non-designated accounts use explicit credentials; auto-enter is explicit single-mode behavior, not a fallback auth path. Logout revokes the family and the next loopback request re-enters; the UI hides sign-out while passwordless.
- Login, setup, and step-up routes are the only space-less app exceptions; step-up never opens/pins the profile space so it works even when the space cannot open.
- Space-open failure (corrupt/newer DB, bootstrap, secret key) maps to typed `503 busy` instead of `500`.

## Spaces

- One profile space per account: one storage manager, one notify bus, one manager stack; lazy open, idle close (skips busy spaces and job-pinned spaces).
- Request handling pins the space (`BeginUse`/`EndUse`) and async jobs pin it for their lifetime (including startup/settlement); closing and deletion wait for active requests and jobs.
- Deletion is ordered and serialized: validate/reserve (refuse busy/active jobs), close handles (close failure leaves files), commit the auth delete, then remove files; a failed commit/revision conflict leaves files and account intact while reserved starts report busy.

## Secrets

- Per-profile AES-256-GCM with a random nonce per secret and a per-profile 32-byte key file (`0600`, auto-created; existing files with group/other permission bits are rejected). GCM AAD binds the secret name and account label so moved/tampered ciphertext fails explicitly. Missing, wrong, or legacy no-AAD key/ciphertext is an explicit decrypt error, never garbage (pre-1.0 reset).
- Secret listings expose name/account metadata only; plaintext is write-only. Deleting a secret is blocked while any API or connection references it.
- Backups include the session signing key and profile secret keys; connection export/import carries secret references/accounts only and reports unresolved references.

## Admin and controls

- Admin endpoints own user management (account PATCH promotes/demotes under the last-active-admin guard), backups (list/create/delete/stage-restore), and system config changes. System config effects are classified: server listen, auth policy values, trusted-proxy policy, and companion config record restart-required reasons on the status owner; `auth.mode`, `http.max_body_bytes`, and compression policy apply live. Auth mode switches (`CanSwitchToMulti` and `ApplyModeSwitchTx`, with the active-admin actor and `single_account_id` patch meta) run inside the config patch transaction. Account delete validates preflight then runs space delete ordered around the auth transaction.
- Admin control actions (restart, re-listen, kick-all sessions, companion control) share the system-config/status owner and never create parallel state; restart closes WAL and database handles cleanly.
- Audit records auth/security events in `auth_audit` with non-secret metadata only (ids, flags, IP prefixes, key ids, config keys/revision, backup/control names, not values); admin security operations (system config patch incl. auth.mode, backup create/delete/stage-restore, restart/relisten, companion control) are audited; audit writes are best-effort and never fail or roll back the security action.

## Invariants

- No password, token plaintext, or secret plaintext is ever stored or logged.
- One transaction covers rotation, invitation acceptance, password change plus family revocation, and account deletion ordering.
- Every app request has exactly one resolved space; isolation is enforced at the edge, not by domain managers.
- Wrong, expired, or stale credentials return typed errors; no fallback auth path (single-mode loopback auto-enter is explicit mode behavior, not a fallback).

## Failure modes

- Malformed/expired token -> 401; mismatched device/origin -> 403; step-up required -> 403 with code; throttled -> 429 with retry-after.
- Space busy on delete/active jobs -> conflict/busy; space open failure -> 503; space close failure refuses without removing files; cleanup failure after account delete reports an error.
- Missing or corrupt key file -> explicit decrypt failure; restore with a newer schema is rejected before swap.

## Future hooks

- **D-117:** unified verification throttling, refresh overlap returning the winning credential, family revocation on self password change by default, device strictness, key rotation/key ids, session/device management, audit surface.
- **D-168:** admin restart, re-listen, kick-all, companion controls over the shared status owner; restart supervision semantics.
- 1.0 gates: backup/restore, migrations, previous-format import become compatibility contracts.
- Single-user variants of admin/banner visibility use the same account/space manager.

## Dropped legacy

- Legacy single-token session schema and compatibility wrappers; separate login-only throttle paths; access-only grace replay that loses the refresh token; opt-in family revocation as the only self-change behavior; inconsistent missing-device-cookie verdicts; system config written by ad hoc managers.
