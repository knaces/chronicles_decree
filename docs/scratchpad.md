# Scratchpad

> **Ephemeral.** Nothing here is authoritative. Prune this file at phase
> boundaries, and promote durable notes into a curated doc, `readme.md`, or
> [deferred.md](deferred.md). Open work lives in `deferred.md` / the active
> plan, never here.

## Verification notes

- Local `go test -race` requires CGO; CI runs the race suite on Ubuntu.
- The CDP smoke harness needs Edge or Chrome and Node 22+ (global `WebSocket`).
- `docs/generated/` is refreshed by `scripts/docs` after schema/route/test
  changes; it is checked by `scripts/check`.
