# Admin controls in the UI (D-168) - issue capture

Status: RECORDED ONLY. Exploration pending; no design locked, no phase authorized. Server-restart semantics are the hard, unresolved part.

## Reported issue (2026-12-08)

Add admin controls through the UI:

- restart server;
- re-listen on change (apply a listen/port change without a manual process bounce);
- kick all users;
- companion server controls.

## Current state (docs-verified, code unverified)

- `/system` already reads and writes auth mode, listen address, and port (`docs/subsystems/security.md:58`).
- `/users` provides admin user CRUD; `/account/sessions` and `/account/sessions/revoke-others` exist, which is session revocation, not a global kick.
- Backup restore already surfaces a restart banner, so some "restart required" UI precedent exists (referenced from `docs/generated/tests.md`).
- Companion lifecycle and settings are owned by `app.companion.*` (`docs/subsystems/configuration-owners.md:33`); its failure visibility is captured separately in `D-163`.
- Auth/security hardening is its own item (`D-117`); this item must not absorb it.

## Open questions (all unverified)

- Restart: there is no documented supervisor. Does the process exit and expect an operator/systemd/Windows-service restart, or re-initialize in-process (rebind listeners, re-open DB, reload sidecars)? In-process re-init is much harder and must be scoped explicitly.
- "Re-listen on change": does changing listen/port drain active connections, reject new ones, or hot-swap a listener? What happens to open streams and SSE/socket sessions?
- "Kick all users": revoke all sessions, close all live sockets, or both? Do kicked users get a reason and a clean re-login path, or a bare 401?
- Single-user mode: is there an admin concept at all, and do these controls appear, degrade, or hide?
- Confirmation and audit: which controls need typed confirmation, and is there an existing audit surface to write to (`D-117` proposes one)?
- Companion controls: start/stop/restart/status only, or also config edit and log view? Must not duplicate the `D-163` status owner.
- Authorization: per-action capability or one admin flag? Any CSRF/step-up requirement for destructive controls.

## Constraints (captured, not authorized)

- Destructive controls require explicit confirmation and must state exactly what will be interrupted.
- Restart must not corrupt SQLite: WAL checkpoint and clean shutdown or the control is not safe to expose.
- No parallel admin state store; reuse the existing `/system` and session endpoints where the action already exists.

## Acceptance sketch (draft)

- An admin panel exposes restart, apply-listen-change, kick-all, and companion controls with current status next to each.
- Each action reports outcome and any required follow-up (for example "process exited; supervisor must restart").
- Actions are permission-checked and confirmed; a failed action does not leave the server in a half-applied state.

## Next step (exploration brief)

- Server lifecycle: `main` wiring, listener creation, shutdown path, SQLite close/checkpoint, sidecar start/stop.
- Existing `/system`, `/users`, and session endpoints: exact capabilities and what is missing.
- Any supervisor or service packaging expectations that make external restart the only viable option.
