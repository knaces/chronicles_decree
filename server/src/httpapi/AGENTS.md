# httpapi tripwires

- Nothing imports `httpapi`; route wiring lives here, managers stay below it.
- `Wrap` owns recover, request id, security headers, and logging; do not add a parallel middleware chain.
- Decode bodies with the strict helper: JSON content type, 64 MB cap, no trailing JSON, unknown fields rejected.
- Map errors through `apperr` sentinels; keep `{error, code}` bodies and the status mapping.
- A new route registers in `MountApp`/`MountGlobal`; per-space routes run inside the authenticated profile space.
- Static hosting is one `FileServer`; API patterns win by ServeMux specificity.
- Job SSE (`/chats/{id}/jobs/{jobID}/events?after=N`) is the only streaming path; no chat-wide replay route.
- No behavior in handlers beyond decode, auth/space guard, manager call, and response encoding.
