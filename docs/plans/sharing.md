# Sharing and bundles

Open work for D-038; deferred lead D-107. Owners: `server/src/bundle/`, `server/src/library/`, `server/src/chat/`, and `server/src/storage/`.

## D-038 - chat sharing bundle

- Export a chat (turns, cast, images, lorebook, state) as `chat_<Name>.tar.zst` on top of branching.
- Chat bundles need the branching data model and are less important than universe/character sharing; the container is ready.
- Trigger: users want to share a story externally or move it between profiles.

## D-107 - sharing repository naming (deferred lead)

- Store shared exports as `[prefix]_name_[user].json` (prefix = content kind, name = display/identity name, user = creator account) so two accounts can publish the same entity name without collisions.
- A server-mediated repository can import/export by one deterministic filename.
- Sharing formats and ownership rules are still settling; current sharing uses per-profile/private folders plus JSON/tar.zst bundles.
- Trigger: after card/promptbook/lorebook formats and per-profile defaults ownership stabilize.
