# Chat reply

## Status

current

## Scope

Reply, continue, regenerate, and generated-command execution: admission, prompt handoff, action and regex transforms, draft creation, party phases, and edit leases.
Draft state and commit rules are [chat-drafts.md](chat-drafts.md); provider transport, pools, and SSE replay are generation concerns; prompt order is [prompting.md](prompting.md).

## Owners

No additional package; the reply path is `chat` (owner: [chat.md](chat.md)).

## Overview

A reply is one job: resolve the connection and secret, append the user turn, pull the Scroll window, transform blocks into messages, stream, strip actions, apply response rules, then create a draft.
The reply path never appends an assistant row directly; the selected draft commits through the group path.
Commands run after the draft exists so `/lastreply` can address the pending reply.

## Precedence

Admission is one in-flight key per `(chat, kind, connection, origin)`; a duplicate target is busy.
Order: preconditions -> user turn -> context window -> `chat/prompt.Messages` -> provider stream -> `action.Run` -> response regex -> draft -> party/universe phases -> generated commands.
Party triggers: `normal` evaluates every member independently each turn; `sticky` tracks `state.present`, with keyword/manual toggle entry and `OFFSTAGE` exit, and cadence/probability only while onstage.
Party response is `individual`, `individual-turn`, or `grouped`; universe response is `user` (deferred), `grouped`, or `individual`.
`reply` and `continue` share one main pipeline; only the setup and anchor differ.
A new user prompt commits every pending group before the row is appended; the first prompt also materializes the greeting.

## Ownership

| Concern | Owner | Contract |
|---|---|---|
| Reply / continue | `chat.Manager.Reply` / `Continue` | one shared `generateMainReply` |
| Regenerate | `RegenerateDraft` / `RegenerateTurn` | active draft or reopened tail group |
| Admission | `generationKey` | per target; released when the job returns |
| Block transform | `chat/prompt.Messages` | the only block-to-message path |
| Reply actions | `action.Run` plus `replyActions` | strip registered blocks, dispatch in scope |
| Commands | `runGeneratedCommands` | after the draft; `<db>` gated by toggle |
| Edit lease | `SetTurnEditing` / `IsEditing` | compressor skips and cancels a leased turn |

## Invariants

- One generation per target; the striped chat lock is never held across prompt build or a provider call.
- Preconditions run first, so a misconfigured chat does not orphan a user turn or finalize drafts.
- A transport failure keeps the user turn; an empty provider reply fails as `apperr.ErrUpstream`.
- A whitespace-only variant is never created or committed; text removed by a rule or action is deliberate suppression (done with empty text, no draft, no reactions).
- `<db>` bodies run only when `actions.db` is true and never for `to_party_generation`; stripping is unconditional.
- Regex-rule commands always run, independent of the action toggle; the seeded `<preplan>` rule strips the block and writes its capture to the summary through `/lastreply`.
- `/lastreply` targets the current group's pending draft first, then a held summary, then the newest committed reply for the same owner and target.
- Single and grouped party replies parse `<turn character="Name">...</turn>`; an empty block is silence, `OFFSTAGE` clears sticky presence, and an untagged single reply is accepted.
- A group is finalized after party phases even when a phase fails, so the main reply cannot stay `generating`.
- An edit lease lasts 10 minutes; a save or close clears it, and the compressor rechecks it after the provider call.
- Regeneration rejects greeting/system turns and any turn outside the newest group.

## Interface

- `POST /chats/{id}/reply`, `/continue`, `/regenerate`, `/drafts/{draftKey}/regenerate`, `/drafts/{draftKey}/select`, `PATCH /drafts/{draftKey}`, `/turns/{turnID}/editing`, `/db`.
- `chat.Manager` `Reply` / `Continue` / `RegenerateDraft` / `RegenerateTurn` / `RunCommand` / `SetTurnSummary` / `SetDraftSummary`.
- `runGeneratedCommands`, `runReplyActions`, `applyResponse`, `promptMetaFor`, `SetTurnEditing` / `IsEditing`.

## Failure modes

- A duplicate target -> `apperr.ErrBusy` (`409`); a missing connection or secret fails before the user turn is appended.
- Empty, non-SSE, or malformed provider output -> `apperr.ErrUpstream` (`502`); the user turn remains.
- A party-phase failure still finalizes the group, so the main reply can commit and no group stays `generating`.
- A failed regeneration before a new variant lands re-arms autosave; the previous reply returns instead of a timer-less carousel.
- `/lastreply` on the composer -> validation error (model/rule only); an ambiguous party owner -> validation error.
- Jobs are in-memory: a restart marks `queued|generating` image rows `interrupted` and never resumes them.
- A lease that is never released expires; a stale compressor write is discarded by the source-text check.
