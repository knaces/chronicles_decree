# Temporary Code

This doc defines how temporary code is marked and removed. The generated
[registry](generated/temporary-code.md) is the authoritative list of current
markers.

## What counts

- `TODO`: planned work, incomplete behavior, or missing validation.
- `FIXME`: known incorrect behavior.
- `XXX`: a dangerous or suspicious area that needs review.
- `HACK`: a deliberate workaround.
- Known stub markers such as `not implemented` and placeholder packages
  (`tts`).

## Marking rules

1. Every marker should say **what** is temporary and **when** it can be removed.
   Bad: `// TODO: fix this`.
   Better: `// TODO: remove when the TTS transport lands (D-005).`
2. Prefer linking a deferred ID (`D-###`) where one exists.
3. Do not leave commented-out code. Delete it; git/history is the archive.
4. Generated files, `node_modules`, `builds/`, and `webui/default/` are excluded
   from the marker scan.

## Removal checklist

- Implement or delete the temporary behavior.
- Remove the marker and any compatibility shim.
- Update [deferred.md](deferred.md) if it tracked the item.
- Regenerate docs and run `scripts/check`.

## Known intentional temporary areas

- `server/src/compressor/` — server worker is implemented (pure-Go heuristic +
  LLMLingua-2 HTTP sidecar); `compressor.Provider` remains the adapter seam for
  new backends, not a placeholder.
- `server/src/tts/` — placeholder package with the `tts.Provider` seam
  (D-005); implement or delete when a TTS transport is chosen.
- `webui/app/src/components/party-manager.ts` — party display mode and the
  per-member Generate action landed 2026-11-20 (FH-18). Remaining: block-level
  regeneration of consecutive party replies is deferred (D-084); the panel's
  committed list expands in place instead of a hover/click side overlay.
