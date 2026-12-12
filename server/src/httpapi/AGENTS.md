# httpapi tripwires

- Nothing imports `httpapi`; route wiring lives here, managers stay below it.
- `Wrap` owns recover, request id, security headers, and logging; do not add a parallel middleware chain.
- Decode bodies with the strict helper: JSON content type, 64 MB cap, no trailing JSON, unknown fields rejected.
- Map errors through `apperr` sentinels; keep `{error, code}` bodies and the status mapping.
- A new route registers in `MountApp`/`MountGlobal`; per-space routes run inside the authenticated profile space.
- Static hosting is `newStaticHandler` under the outer mux; API patterns win by ServeMux specificity; UI ids come from `themeid`.
- The chat sync stream (`/chats/{id}/sync/events`) is the display authority; job SSE (`/chats/{id}/jobs/{jobID}/events`) is debug/status only.
- Sync events assign one monotonic `seq` per chat under `TurnManager.mu`; handlers only serialize, never mutate turn state.
- `GET /capabilities` advertises `chat_sync:1`; draft routes and the `regenerate_draft` job kind are retired.
- No behavior in handlers beyond decode, auth/space guard, manager call, and response encoding.
