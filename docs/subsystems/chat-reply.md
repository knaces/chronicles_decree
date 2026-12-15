# Chat reply

## Status

current

## Scope

Reply, continue, regenerate, and generated-command execution: admission, prompt handoff, action and regex transforms, candidate updates, party phases, and edit leases.
Turn storage and commit rules are [chat.md](chat.md); provider transport, pools, and SSE replay are generation concerns; prompt order is [prompting.md](prompting.md).

## Owners

No additional package; the reply path is `chat` (owner: [chat.md](chat.md)).

## Overview

A reply is one job: resolve the connection and secret, build the Scroll profile payload with the new message as `main`, dispatch the provider stream, write the user boundary row, emit `start`, stream, strip actions, apply response rules, then commit the visible row immediately at its reserved position.
`runMainStage` (`chat/reply_stage.go`) is the one primary stage behind reply, continue, and regenerate: ready gate, stream, actions, commit, `done`; the caller owns the token, settlement, party phases, and generated commands.
Regeneration is the destructive `regenerate(afterTurnID, stages)` primitive: delete every row after the target by `(position, id)`, then run the stage mask. R2/R3/R4/R5/F23 and the F5 follow-up are entries, not separate paths; there is no in-place rewrite and no non-tail rejection.

## Precedence

Admission is one in-flight key per `(chat, kind, connection, origin)`; a duplicate target is busy. One live text job per chat.
Order: preconditions -> payload build -> dispatch -> boundary write/settle -> token -> `start` -> deltas -> commit -> party -> generated commands.
Regenerate order: resolve entry and mask -> refuse a live text job (`409`) -> flush selections -> keep slots (R3/F5) -> delete after the target -> stale/lease/activity -> scroll `deleted` -> `history_delete` -> `current_turn_closed` -> build `main` from the target -> dispatch -> begin with kept slots -> run the mask.
Entry mask: a prompt boundary defaults to primary + configured party + enabled follow-up; a primary defaults to party + follow-up with the primary kept; the last party row defaults to follow-up only. Explicit `stages` narrow the entry mask and never widen it.
Party triggers are `normal` (independent per turn) or `sticky` (`state.present`, keyword/toggle entry, `OFFSTAGE` exit); party response is `individual`, `individual-turn`, or `grouped`, and universe response is `user` (deferred), `grouped`, or `individual`.
`reply` and `continue` share one main pipeline; only the setup and anchor differ.
A new user prompt cancels prior party/regenerate jobs, commits non-empty streamed text at its reserved position, and invalidates the old turn token before appending the row.

## Ownership

| Concern | Owner | Contract |
|---|---|---|
| Reply / continue | `chat.Manager.Reply` / `Continue` | shared `generateMainReply` |
| Regenerate | `regenerate` + `runMainStage` | delete after the target, run the mask, keep R3/F5 predecessors |
| Regenerate job | `StartRegenerate` / `StartParty` | `{after_turn_id, stages?}`; the party route resolves the primary (R3) |
| Admission | `generationKey` | per target; one live text job per chat |
| Profile + transform | `scroll.Manager.RenderProfile` / `chat/prompt.Messages` | engine-built blocks, then the only block-to-message path; ids stay on their profile entry |
| Reply actions | `action.Run` plus `replyActions` | strip registered blocks, dispatch in scope |
| Commands | `runGeneratedCommands` | after the committed row; `<db>` gated by toggle |
| Edit lease | `SetTurnEditing` / `IsEditing` | compressor skips and cancels a leased turn |

## Invariants

- One generation per target; the striped chat lock is never held across prompt build or a provider call.
- Preconditions run first, so a misconfigured chat does not orphan a user turn or cancel queued work.
- A whitespace-only candidate is never written; text removed by a rule or action is deliberate suppression (done with empty text, no row, no reactions).
- `<db>` bodies run only when `actions.db` is true and never for `to_party_generation`; stripping is unconditional.
- Regex-rule commands always run, independent of the action toggle; the seeded `<preplan>` rule strips the block and writes its capture to the summary through `/lastreply`.
- `/lastreply` targets the newest committed reply for the same owner and target.
- Single and grouped party replies parse `<turn character="Name">...</turn>`; an empty block is silence, `OFFSTAGE` clears sticky presence, and an untagged single reply is accepted.
- The stream gate hides registered blocks and boundary spans (a matched boundary span stays non-display while streaming even when `Find` does not match it; grouped `<turn>` wrappers hide while their bodies render); a flushed opener is retracted when its body arrives, and a timed-out or capped capture releases text without disabling the rule. The final `ApplyResponse` pass is authoritative.
- Every completed reply is committed immediately at its reserved position; no transient turn table exists.
- A committed swipe updates one row and publishes `slot_candidate_add`/`slot_select` plus `history_patch`; regenerate is the only delete-then-generate path. Regenerate rows start at `1/1` variants; deleted candidates are unrecoverable, while R3/F5 keep predecessor candidates with their ids.
- A live text job refuses a new text job and any regenerate with `apperr.ErrBusy`; regenerate never cancels (M-21).
- A regenerate stage failure after the delete stands: committed rows stay, the turn is complete-but-short, and the error belongs to the attempt.
- A greeting is not a regenerate target; R1/R6 still apply.
- A late completion from a previous turn is rejected by its turn token; text already streamed before a new prompt is committed at its reserved position, never appended after the new prompt.
- A party/universe phase failure leaves the main reply committed; pending slots are dropped and the failure is reported as `slot_error` before `slot_remove`.
- Stages are `primary` -> `party` -> `followup`; the client progress pair counts stages with a candidate or a committed row, never slots or rows.

## Interface

- `POST /chats/{id}/reply`, `/continue`, `/regenerate`, `/party/generate`, `/turns/{turnID}/editing`, `/db`.
- `/regenerate` body `{after_turn_id, stages?: ["primary","party","followup"], request_id?}`; `/party/generate` is the R3 entry for the current primary.
- `POST /chats/{id}/sync/slots/{slot}/select`, `GET /chats/{id}/sync`.
- `chat.Manager` `Reply` / `Continue` / `StartRegenerate` / `StartParty` / `SelectCurrentCandidate` / `RunCommand` / `SetTurnSummary`.
- `runMainStage`, `regenerate`, `runPartyPhases`, `runGeneratedCommands`, `runReplyActions`, `applyResponse`, `promptMetaFor`, `SetTurnEditing` / `IsEditing`.

## Failure modes

- A duplicate target -> `apperr.ErrBusy` (`409`) naming the live job; a missing connection or secret fails before any row is written.
- A greeting or unsupported regenerate target -> validation error; a live text job covers the target -> `409`, never an auto-cancel.
- Empty, non-SSE, or malformed provider output -> `apperr.ErrUpstream` (`502`); the boundary row remains and a regenerate deletion stands.
- A failed swipe leaves the committed row id, position, and text unchanged.
- `/lastreply` on the composer -> validation error (model/rule only); an ambiguous party owner -> validation error.
- Jobs are in-memory: a restart marks `queued|generating` image rows `interrupted` and never resumes them.
- A lease that is never released expires; a stale compressor write is discarded by the source-text check.
