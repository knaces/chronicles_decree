# Active plans

## Active
## Deferred
- [Browser compression engines](browser-compression.md) -- planned, implementation deferred: compression stays an optional row field (prompt builder falls back to raw text); engines are a priority order (browser first, server fallback), each disableable; lease+CAS remains the single write path with engine-scoped owners. C1 server slice (engine registry + arbitration + config); no manual per-turn compression control (compression is contextual: edits clear compressed state).

Open issues and unscheduled backlog: [backlog.md](backlog.md) -- authoritative list; evaluate with Active plans for next-work recommendations.
