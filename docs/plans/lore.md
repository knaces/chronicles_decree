# Lorebook save/export and cooldowns

Open work for D-121 and D-124. Owners: `server/src/lorebooks/`, `server/src/lorebookmgr/`, `server/src/scroll/lore.go`, and `webui/app/src/components/settings/`.

## D-121 - chat lorebook save/export

- Chat-scoped lorebook books are entity-owned and cannot be exported.
- Add "save as user lorebook" (copy the chat book into a named user book) and an export path (JSON bundle and/or the shared folder).
- The manager already exports user books; chat books need a copy-to-user seam plus UI.

## D-124 - transient lore cooldown

- Record the turn an entry last triggered and suppress re-triggering for X turns.
- Meaningful only for transient/probability entries and future rebuild-triggered references; static/baked/appended references already live in the scroll window and cannot re-trigger.
- `match_cooldown` is not in the entry model; implement the cooldown state/store, API, and editor when transient pacing needs it.
