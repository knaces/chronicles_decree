# Authentication and session hardening

Open work for D-117. Owners: `server/src/auth/`, `server/src/httpapi/`, and `server/src/space/`.

- The 30-second refresh overlap should return the current refresh token as well as an access token, so a lost winning response does not burn the session.
- Revoke every session family on admin password reset (and optionally self-service changes).
- Throttle `/auth/step-up` and `/account/password` the way login is throttled; today they are unlimited password oracles and a PBKDF2 CPU amplifier.
- Treat a missing device cookie on a device-bound family as a mismatch; today it silently drops the device verdict.
- Make a password change revoke other families by default.
- Add a session/device management and audit surface; consider key rotation; revisit absolute vs sliding session lifetime.
- The current atomic rotation is sufficient for now; this is the larger security pass.
- Trigger: a security review, multi-user deployment, or a reported session-loss/revocation incident.
