# Scratchpad

> **Ephemeral.** Nothing here is authoritative. Prune this file at phase
> boundaries, and promote durable notes into a curated doc, `readme.md`, or
> [deferred.md](deferred.md).

## Open questions

- Should `scripts/e2e` be wired into CI with a pinned browser, or stay a local
  harness? (D-010)
- What coverage baseline is realistic before enforcing thresholds? (D-011)
- Should universe/lorebook validation errors surface their detail as 400s?
  (D-013)

## Working notes

- Phase 3 generated docs live under `docs/generated/`; run `scripts/docs` after
  schema/route/test changes.
- The archived architectural spec is at
  `docs/archive/architectural-spec.txt`.

## Verification notes

- Local `go test -race` requires CGO; CI runs the race suite on Ubuntu.
- The CDP smoke harness needs Edge or Chrome and Node 22+ (global `WebSocket`).
