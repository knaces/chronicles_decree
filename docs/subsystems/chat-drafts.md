# Chat drafts

## Status

current

## Scope

Transient turn groups, assistant slots, variants, greeting seeding, group commit, and turn metadata.
Session settings and committed history are [chat.md](chat.md); reply admission and command order are [chat-reply.md](chat-reply.md).

## Owners

No additional package; group and draft state is `chat` (owner: [chat.md](chat.md)), and its durable mirror is owned by [data.md](data.md).

## Overview

A reply opens one transient `turn_group`; every assistant output in it is a `turn_draft` slot with variants and a selected index.
The table is the durable mirror of the in-memory cache; `GET /chats/{id}/groups` restores transient generation after navigation or reload.
Committing writes the selected variants to `chatlog` and removes the group in one transaction.

## Precedence

Greeting seed: an empty log uses the active scenario's first messages as a draft carousel; no scenario seeds one blank editable opening.
Commit order is `position`, then `slot`; a pending or whitespace-only slot is skipped, and a greeting commits as `origin=greeting`.
Auto-commit is 30 seconds (`DraftTimeout`); generation, selection, and edit reset it, and the next user prompt commits every group.
Regeneration reopens one tail group; history regeneration first reopens the committed rows as drafts, marks dependent drafts stale, then streams a new target variant.

## Ownership

| Concern | Owner | Contract |
|---|---|---|
| Group | `turn_group` / `CreateTurnGroup` | one transient generation |
| Draft slot | `turn_draft` / `PutTurnDraft` | variants, selection, flags, auto-commit time |
| Variant set | `SelectDraftVariant` / `UpdateDraftVariant` | dirty flag, summary reset, sibling stale |
| Greeting | `ensureGreetingDraft` | one-draft group; blank opening skipped on commit |
| Commit | `CommitTurnGroup` | insert selected rows, delete drafts and group, remap reply-to |
| Reopen | `ReopenGroup` | upsert group, delete committed rows, write drafts in one transaction |
| Metadata | `storage.TurnMeta` | owner/target, group/slot, reply-to, prompt stats |

## Invariants

- Group commit, group reopen, and branch clone are each one storage transaction; a failed commit leaves the group open, so a retry cannot duplicate replies.
- `CommitTurnGroup` resolves reply-to-draft keys to ids of earlier turns in the same batch, then clears the draft keys.
- Images queued against a draft key re-anchor to the committed turn in the same commit transaction.
- A pending slot reserves its position with no variants and is always skipped; an empty or whitespace-only variant is never committed.
- Every draft slot carries `TurnMeta`: `group_id`, `slot`, `phase`, `owner_*`, `target_*`, `reply_to_*`, `anchor_turn_id`, `source`, `system`, and an `extra` map.
- `PromptMeta` rides per variant and per committed turn; `stale` means the transcript changed after the prompt was sent.
- Editing a turn marks its own and every later prompt stale; reorder marks all; editing or selecting a variant marks sibling party/universe prompts stale.
- Selection and edit reset the group timer; a group with no timer never stays committed-less after a failed regeneration because the failure re-arms it.
- The greeting group never arms a timer; an untouched blank greeting is dropped, not written as an empty assistant turn.
- A scenario switch replaces a tail greeting instead of stacking a second one; existing story turns are never rewritten.

## Interface

- `GET /chats/{id}/groups`, `GET /chats/{id}/drafts`, `PATCH /chats/{id}/drafts/{draftKey}`, `POST /chats/{id}/drafts/{draftKey}/select`, `POST /chats/{id}/drafts/{draftKey}/regenerate`, `POST /chats/{id}/groups/{groupID}/commit`.
- `chat.Manager` `ListDraftGroups` / `ListDrafts` / `DraftView` / `SelectDraftVariant` / `UpdateDraftVariant` / `CommitGroup` / `CommitAllDraftGroups`.
- `chat.Manager` `RegenerateDraft` / `RegenerateTurn`; `storage.CommitTurnGroup` / `ReopenGroup` / `DeleteTurnGroup`.

## Failure modes

- One draft per group is guaranteed by the draft key; a slot without a variant is rejected unless it is a pending placeholder.
- Creating a draft after its group committed -> validation error; no orphan draft remains.
- A failed group commit leaves drafts and rows intact for retry.
- A failed regeneration before a new variant lands re-arms autosave; the previous reply is restored instead of a timer-less carousel.
- A whitespace-only provider reply -> `apperr.ErrUpstream`; no blank variant enters the carousel.
- A draft write while the chat lock is held by the same goroutine is safe only through the `*Locked` variants; other entry points take the lock themselves.
