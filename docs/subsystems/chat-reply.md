# Chat reply

## Status

current

## Scope

Reply, continue, regenerate, and generated-command execution: admission, prompt handoff, action and regex transforms, candidate updates, party phases, and edit leases.
Turn storage and commit rules are [chat.md](chat.md); provider transport, pools, and SSE replay are generation concerns; prompt order is [prompting.md](prompting.md).

## Owners

No additional package; the reply path is `chat` (owner: [chat.md](chat.md)).

## Overview

A reply is one job: resolve the connection and secret, append the user turn, build the Scroll profile payload, transform blocks into messages, stream, strip actions, apply response rules, then commit the visible row immediately at its reserved position.
The current turn is derived from the newest prompt; `TurnManager` keeps only the in-flight candidate text and reserved slots for snapshots and swipes.
A committed swipe streams a new candidate and rewrites that exact row; commands run after the row exists so `/lastreply` can address the committed reply.

## Precedence

Admission is one in-flight key per `(chat, kind, connection, origin)`; a duplicate target is busy.
Order: preconditions -> user turn -> profile payload -> `chat/prompt.Messages` -> provider stream -> `action.Run` -> response regex -> immediate commit -> party/universe phases -> generated commands.
Party triggers: `normal` evaluates every member independently each turn; `sticky` tracks `state.present`, with keyword/manual toggle entry and `OFFSTAGE` exit, and cadence/probability only while onstage.
Party response is `individual`, `individual-turn`, or `grouped`; universe response is `user` (deferred), `grouped`, or `individual`.
`reply` and `continue` share one main pipeline; only the setup and anchor differ.
A new user prompt cancels prior party/regenerate jobs, commits non-empty streamed text at its reserved position, and invalidates the old turn token before appending the row; the opening greeting is already committed.
A swiped row keeps its id/position: the new candidate is appended in memory, selected, and written with `UpdateChatTurnContent`; a non-tail target is rejected.

## Ownership

| Concern | Owner | Contract |
|---|---|---|
| Reply / continue | `chat.Manager.Reply` / `Continue` | one shared `generateMainReply` |
| Regenerate | `RegenerateTurn` / `SelectCurrentCandidate` | in-place current-turn rewrite |
| Admission | `generationKey` | per target; released when the job returns |
| Profile + transform | `scroll.Manager.RenderProfile` / `chat/prompt.Messages` | engine-built blocks, then the only block-to-message path; ids stay on their profile entry |
| Reply actions | `action.Run` plus `replyActions` | strip registered blocks, dispatch in scope |
| Commands | `runGeneratedCommands` | after the committed row; `<db>` gated by toggle |
| Edit lease | `SetTurnEditing` / `IsEditing` | compressor skips and cancels a leased turn |

## Invariants

- One generation per target; the striped chat lock is never held across prompt build or a provider call.
- Preconditions run first, so a misconfigured chat does not orphan a user turn or cancel queued work.
- A transport failure keeps the user turn; an empty provider reply fails as `apperr.ErrUpstream`.
- A whitespace-only candidate is never written; text removed by a rule or action is deliberate suppression (done with empty text, no row, no reactions).
- `<db>` bodies run only when `actions.db` is true and never for `to_party_generation`; stripping is unconditional.
- Regex-rule commands always run, independent of the action toggle; the seeded `<preplan>` rule strips the block and writes its capture to the summary through `/lastreply`.
- `/lastreply` targets the newest committed reply for the same owner and target.
- Single and grouped party replies parse `<turn character="Name">...</turn>`; an empty block is silence, `OFFSTAGE` clears sticky presence, and an untagged single reply is accepted.
- The stream gate hides registered blocks and boundary spans; a flushed opener is retracted when its body arrives, and a timed-out or capped capture releases text without disabling the rule.
- A matched boundary span is non-display while streaming even when `Find` does not match the span; the final `ApplyResponse` pass decides what is stored.
- Grouped party `<turn>` wrappers are stripped from the live stream; only the section bodies render, and completion parsing stays authoritative.
- Every completed reply is committed immediately at its reserved position; no transient turn table exists.
- A committed swipe updates one row and publishes `slot_candidate_add`/`slot_select` plus `history_patch`; no delete-and-reinsert path runs in production.
- A late completion from a previous turn is rejected by its turn token; text already streamed before a new prompt is committed at its reserved position, never appended after the new prompt.
- A party/universe phase failure leaves the main reply committed; pending slots are dropped and the failure is reported on `slot_error`.
- Stages are `primary` -> `party` -> `followup`; the client progress pair counts stages with a candidate or a committed row, never slots or rows.
- An edit lease lasts 10 minutes; a save or close clears it, and the compressor rechecks it after the provider call.
- Regeneration rejects greeting/system turns and any turn outside the current turn.

## Interface

- `POST /chats/{id}/reply`, `/continue`, `/regenerate`, `/turns/{turnID}/editing`, `/db`.
- `POST /chats/{id}/sync/slots/{slot}/select`, `GET /chats/{id}/sync`.
- `chat.Manager` `Reply` / `Continue` / `RegenerateTurn` / `SelectCurrentCandidate` / `RunCommand` / `SetTurnSummary`.
- `runGeneratedCommands`, `runReplyActions`, `applyResponse`, `promptMetaFor`, `SetTurnEditing` / `IsEditing`.

## Failure modes

- A duplicate target -> `apperr.ErrBusy` (`409`); a missing connection or secret fails before the user turn is appended.
- Empty, non-SSE, or malformed provider output -> `apperr.ErrUpstream` (`502`); the user turn remains.
- A late completion after a new prompt is dropped by the turn token; the streamed prefix remains the committed row.
- A failed swipe leaves the committed row id, position, and text unchanged.
- `/lastreply` on the composer -> validation error (model/rule only); an ambiguous party owner -> validation error.
- Jobs are in-memory: a restart marks `queued|generating` image rows `interrupted` and never resumes them.
- A lease that is never released expires; a stale compressor write is discarded by the source-text check.
