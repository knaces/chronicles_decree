# Media limit

**Purpose.** An administrator can bound how much space the media files of one profile take. Off by default, and out of the way for a single user, who still sees how much space the files take.

## Model

- **One number per account:** `account.media_limit_bytes`, 0 = no limit. `media.new_profile_limit_bytes` of the [system config](configuration.md) is copied into each account an administrator adds; changing it never touches existing accounts, and the account of the first setup has no limit.
- **What counts:** every file of the profile's media store (`users/<id>/media`): pictures and backgrounds of chats, spoken audio, galleries and avatars. The databases (chats, lore, cards, settings) neither count nor stop: text is never refused.
- **What does not count:** the server's shared folder (it belongs to nobody), backups, speech previews and uploaded documents (never stored).
- **What an administrator sees:** the total and the limit of each account. The profile itself also sees the kinds and its largest chats and cards, and every chat with spoken audio (`GET /account/media`).

## The check

`media.Store` is the one place that saves files, so it holds the check and the count:

| Call | For | At the limit |
|---|---|---|
| `Write` | uploads, imports, copies between cards | refused when the file does not fit |
| `Room`, then `WriteAdmitted` | a file somebody pays for: a picture or speech being made | refused before the provider is asked; once begun it is kept, so a total can pass the limit by the files under way |
| `Fits`, then `WriteAdmitted` | a card import that replaces a gallery | counts the files it replaces as free |
| `Copy` | the pictures of a branch | never refused, but counted: a chat goes on |

- The refusal is `media_limit` (413) with `limit_bytes` and `used_bytes`, and says what to do.
- **By hand** (a picture, a regenerate, an upload, an import): the caller gets the refusal at once. **By itself** (a picture a reply asked for or every Nth reply): the job ends without a row and with a note in Activity, like the daily maximum of a connection.
- **Speech** already made plays on; a new part ends its job with the refusal.
- **Imports** keep their all-or-nothing rule: a file, a card or a chat whose pictures do not fit adds nothing. A profile file reports the entry and goes on with the next.
- **A restore** replaces the files on disk and never asks. What is above the limit afterwards stays, as it does when a limit is lowered: nothing is ever deleted because of the limit.

## Counting

- The store counts its folder when somebody first asks, and from then on adds and subtracts with each change under one lock. A deleted folder or a failed change makes the next question count again, so the number cannot drift.
- An administrator's list counts the folders of all accounts, open or not.

## Ownership

| Concern | Owner |
|---|---|
| Count, check, wording of the refusal | `internal/media` (`usage.go`) |
| The limit of an account and the default of new ones | `internal/auth`, system config |
| Joining the two | `internal/space` (`Options.MediaLimit`) |

## Future hooks

- Music and any later media call `Room` before a paid call and save through the same store; a new top folder is a new kind by itself.
