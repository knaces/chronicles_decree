# Prompting scopes, payloads, and view transforms

Open work for D-112; deferred lead D-161. Owners: `server/src/scroll/`, `server/src/chat/`, `webui/app/src/components/chat/`, and `webui/app/src/components/library/`.

## D-112 - view pipeline macros/regex

- Apply live macros and response regex to rendered history text (display-only) so the view matches the transformed prompt.
- Build on the existing rich-text formatting; no storage or submission change.
- Macros stay live at prompt assembly; this is a renderer change, not a second prompt pipeline.

## D-161 - lore surface scoping (deferred lead)

- Add a `surfaces` field to lore entries; keep `lorebooks.Spec.Scope` for trigger text/method scope.
- Filter matches by the active surface before selection. Baked/static lore then changes the surface prefix and cache key.
- Evaluate and budget each surface independently; `ignore_budget` remains per surface.
- Verify cadence, turn counts, recursion, and transient re-roll per surface before authorizing; do not reuse the chat-scoped append path blindly.
- Owner files: `server/src/lorebooks/spec.go`, `evaluate.go`, `scroll/contributors.go`, and the lorebook editor UI.
