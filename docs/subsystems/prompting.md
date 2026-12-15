# Prompting

## Status

current

## Scope

Ordered block assembly, the block-to-message payload contract, macros, request and response regex, and reply actions.
Budget, cache identity, compression, and lore triggers are owned by [prompting-scroll.md](prompting-scroll.md) and [prompting-lore.md](prompting-lore.md).

## Owners

`scroll` (contributor order and payload blocks), `promptscope` (surface vocabulary), `macros` (token expansion), `regex` (rule compile and apply), `action` (registered reply blocks).

## Overview

`scroll` is a read-only context engine: chat writes rows, the compressor writes compressed text, and a pull composes the provider payload.
`chat/prompt.Messages` is the only block-to-message transform for scene, party, universe reactions, image textgen, and the debug preview; `scroll.ProfilePlan` owns each profile's block order.
Every payload belongs to one generation surface (`user`, `party`, `universe`) and one profile shape; `promptscope.Set` owns the surface list and an empty scope means every surface.
Order is a KV-cache contract: static -> scroll -> transient -> volatile, and contributors are a fixed slice rather than a sorted set.
## Precedence

Static contributors run in this order: card instructions, card example, promptbook instruction, scenario instruction, chat define, party cast, baked references.
Card instructions/post instructions, scenario instruction/post, and promptbook instruction/post filter on the payload surface; card example, chat define, party cast, action writer, and lore stay on every surface, and image textgen reads the scenario instruction as `user`.
Post contributors append scenario post, card post, and promptbook post to the volatile tail; the optional action writer is a separate volatile block.
`compose` emits static, scroll (summary, middle, verbatim, appends), transient, then volatile (action writer, post instructions).
Party instruction text is append-only: shipped text -> profile appends -> chat/party overrides; universe wrappers and the user final replace when present, and cards contribute personality/example, never party system instructions.
Party and universe reactions pull their own surface payload: the scene reply is `user`, party generation is `party`, and universe reactions are `universe`; a short format adds the `party_rows` grouping.
`FinalRole` rewrites the trailing instruction role before macro expansion; a trailing chat turn is never rewritten.
Macros expand before request-side regex; response-side regex runs on generated text and never sees macros.
Macro set: `{{user}}`, `{{universe}}`, `{{self}}`, `{{party}}`, `{{allparty}}`, `{{allnotuser}}`, `{{firstnotuser}}`, `{{image_model}}`; `{{party}}` is party-builder only and `{{image_model}}` is image-only.
Reply actions strip registered blocks before response regex; response regex then rewrites the saved text.

## Ownership

| Concern | Owner | Contract |
|---|---|---|
| Contributor + section order | `scroll.rebuildContributors` / `scroll.compose` | fixed named slice; static -> scroll -> transient -> volatile |
| Surface vocabulary | `promptscope.Set` | user/party/universe; empty = every surface |
| Surface payload | `scroll.Manager.Window` / `scroll.Payload` | one engine entry per chat, identity, surface, grouping, profile; the explicit main (text, turn refs, or continue) and its history strip |
| Profile shape | `scroll.ProfilePlan` / `scroll.Manager.RenderProfile` | exact block order, trim/hash boundaries, tokens, cache hints |
| Block to message | `chat/prompt.Messages` | macros, request rules, speaker tags, role clamp, same-role merge |
| Prompt trim | `scroll.TrimBlocks` / `chat/prompt.Budget` | one trim path; `Budget` delegates |
| Macros | `macros` | one pass per block; missing context stays literal |
| Request rules | `regex.Engine.ApplyRequest` | `to_provider` targets and block groups |
| Response rules | `regex.Engine.ApplyResponse` | `from_provider` rewrite before storage |
| Reply blocks | `action.Run` | strip every registered tag, dispatch in-scope handlers |

## Invariants

- Prompt order is never sorted; a new block source adds one contributor at the end, and `Section` controls static/scroll/transient/volatile placement (no caller reorders a composed payload).
- `promptscope.Set` is the only surface list; empty means every surface, never hidden, and an unknown value fails validation.
- Scope filters after the per-chat toggle and never crosses a surface; `Required` removes only the toggle.
- Static scope changes split the prefix hash and cache key; post-only scope differences and volatile profile tails do not, and post entries/actions never enter the cached prefix.
- `chat/prompt.Messages` merges consecutive same-role messages and clamps unknown roles to `system`.
- Request regex sees macro-expanded text; response regex sees raw generated text. They never share a target list.
- A rule may target only one section; mixing `to_provider` and `from_provider` targets fails compilation and the rule is skipped.
- A chat may disable merged rules by id; disabling drops the rule at compile time and never mutates the card or profile source.
- Invalid regex or action handler errors never discard the reply.
- Only registered action tags are stripped; unknown tags remain visible.
- `<db>` bodies run only when `actions.toggles.db` is true and never for a `to_party_generation` target; stripping is unconditional.

## Interface

- `GET /chats/{id}/context`, `POST /chats/{id}/payload` (profile kind, prefix hash, trimmed total, cache key, plus per-party prompts), `POST /chats/{id}/db`.
- `chat/prompt.Messages`, `chat/prompt.Budget` (delegates to `scroll.TrimBlocks`), `macros.ExpandAll`, `macros.ExpandSelf`, `macros.ExpandUniverse`, `macros.ExpandImageModel`.
- `regex.CompileSet`, `regex.Engine.ApplyRequest`, `ApplyResponse`, `CommandsRequest`, `ResponseGates`; `action.Run` and `action.Pattern`.
- `scroll.Manager.Window(ctx, chatID, scroll.Window{ConnID, Surface, Grouping, Profile, Main})` and `RenderProfile`; `Main` names the newest message (continue zero value, text, or turn refs) and `Promptbook` placement/scope is library data read by the engine.

## Failure modes

- Missing macro context leaves the token literal, making a typo visible instead of silently blank.
- Macro expansion is one pass; a value introduced by expansion is not expanded again.
- A `from_provider` rule without both boundaries runs only on the finished reply; a half-specified boundary pair is rejected.
- A malformed request rule is skipped per rule; a malformed rule set never fails generation.
- An invalid scope rejects the card or promptbook write; a scoped static instruction changes the provider prefix, so never reuse a scene cache id on another surface or profile.
- `splitUniversePayload` filters `SourceActionWriter`, so the optional `<db>` writer instruction is not sent by the reaction layouts (trap).
- Action parse or apply errors are collected in `action.Result.Errors` and never replace the visible reply.
- `/lastreply` is model/rule-only; `POST /chats/{id}/db` accepts `/db` commands only.
