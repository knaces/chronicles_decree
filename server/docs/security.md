# Security: auth, spaces, secrets, admin

**Purpose.** Protect a single- or multi-user installation: authenticate accounts, isolate per-account spaces, guard state-changing requests, encrypt secrets at rest, and keep administration explicit. Enforcement lives at the HTTP edge and in the auth/space managers; domain managers assume a resolved space.

## Accounts and modes

- Modes: `single` (default) and `multi`. Switching to multi requires every active/login account to have a password (pending invitations stay passwordless until accepted).
- Passwords: PBKDF2-SHA256 with per-password salt and high iterations; minimum length; usernames trimmed, lowercased, unique case-insensitively. First-account setup is loopback-only and only when no account exists.
- Invitations: one pending invite per passwordless account, 72h TTL, hashed token; acceptance atomically sets the password and consumes the invite.
- The last active admin cannot be demoted or deleted; an admin password reset revokes every session family.

## Sessions and tokens

- Access token: short-lived (15m), HttpOnly SameSite=Lax cookie (Secure on HTTPS). Refresh token: sliding 30d, signed envelope carrying family, user, device, generation, issued/expiry; only hashes are stored.
- Rotation: refresh consumes the old token and writes the replacement pair in one transaction. Replay within the grace window (30s) returns the same winning refresh credential (server retains or re-derives the winning envelope until grace expires); replay after grace or on device mismatch revokes the whole family.
- Device strictness is one rule: a missing device cookie on a device-bound family is a mismatch for both refresh and live access checks.
- Signals (device, user-agent, IP prefix) are non-blocking risk verdicts; an unsafe request from a bound family without a current step-up is rejected `403 step_up_required` until password step-up rebinds.
- Verification throttling is one mechanism keyed by account+IP for login, step-up, password change, and invitation acceptance (prevents PBKDF2 CPU amplification). Cookies clear together on logout; rotation is transparent at the edge.
- Session management and audit (list/revoke families, view device/signal history, key rotation with key ids) extends the same auth manager, never a parallel store.

## Request guard

- Unsafe methods require same-origin `Origin`/`Referer` when present; mismatches reject before routing.
- Resolve account -> authenticate -> step-up check -> open/pin the account's space -> handle; paths address ids only within that space. No route reads another space's data.
- Login, setup, and step-up routes are the only space-less app exceptions.

## Spaces

- One profile space per account: one storage manager, one notify bus, one manager stack; lazy open, idle close (skips busy spaces), deletion refuses busy spaces and removes files after closing handles.
- Request handling pins the space (`BeginUse`/`EndUse`); closing and deletion wait for active requests and jobs.

## Secrets

- Per-profile AES-256-GCM with a random nonce per secret and a per-profile 32-byte key file (`0600`, auto-created). Missing or wrong key is an explicit decrypt error, never garbage.
- Secret listings expose name/account metadata only; plaintext is write-only. Deleting a secret is blocked while any API or connection references it.
- Backups include the session signing key and profile secret keys; connection export/import carries secret references/accounts only and reports unresolved references.

## Admin and controls

- Admin endpoints own user management, backups (list/create/delete/stage-restore), and system config changes. Listen/port writes record restart-required rather than hot-applying; auth mode applies immediately.
- Admin control actions (restart, re-listen, kick-all sessions, companion control) share the system-config/status owner and never create parallel state; restart closes WAL and database handles cleanly.
- Audit records auth/security events in `auth_audit` with non-secret metadata only (ids, flags, IP prefixes, key ids); audit writes are best-effort and never fail or roll back the security action.

## Invariants

- No password, token plaintext, or secret plaintext is ever stored or logged.
- One transaction covers rotation, invitation acceptance, password change plus family revocation, and account deletion ordering.
- Every app request has exactly one resolved space; isolation is enforced at the edge, not by domain managers.
- Wrong, expired, or stale credentials return typed errors; no fallback auth path.

## Failure modes

- Malformed/expired token -> 401; mismatched device/origin -> 403; step-up required -> 403 with code; throttled -> 429 with retry-after.
- Space busy on delete -> conflict; space open failure -> 503; cleanup failure after account delete reports an error.
- Missing or corrupt key file -> explicit decrypt failure; restore with a newer schema is rejected before swap.

## Future hooks

- **D-117:** unified verification throttling, refresh overlap returning the winning credential, family revocation on self password change by default, device strictness, key rotation/key ids, session/device management, audit surface.
- **D-168:** admin restart, re-listen, kick-all, companion controls over the shared status owner; restart supervision semantics.
- 1.0 gates: backup/restore, migrations, previous-format import become compatibility contracts.
- Single-user variants of admin/banner visibility use the same account/space manager.

## Dropped legacy

- Legacy single-token session schema and compatibility wrappers; separate login-only throttle paths; access-only grace replay that loses the refresh token; opt-in family revocation as the only self-change behavior; inconsistent missing-device-cookie verdicts; system config written by ad hoc managers.
