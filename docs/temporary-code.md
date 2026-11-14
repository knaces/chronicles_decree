# Temporary Code

This doc defines how temporary code is marked and removed. The generated
[registry](generated/temporary-code.md) is the authoritative list of current
markers.

## What counts

- `TODO`: planned work, incomplete behavior, or missing validation.
- `FIXME`: known incorrect behavior.
- `XXX`: a dangerous or suspicious area that needs review.
- `HACK`: a deliberate workaround.
- Known stub markers such as `NativeStub`, `not implemented`, and placeholder
  packages (`tts`, server compressor).

## Marking rules

1. Every marker should say **what** is temporary and **when** it can be removed.
   Bad: `// TODO: fix this`.
   Better: `// TODO: remove when the native image provider lands (D-004).`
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

- `server/src/compressor/` — no-op server compressor.
- `server/src/tts/` — placeholder package.
- `server/src/image/` native multimodal path — explicit `NativeStub`.
- `server/src/user/quickreplies.go` — stub type.
- Retired architectural text under `docs/archive/` — historical only.
