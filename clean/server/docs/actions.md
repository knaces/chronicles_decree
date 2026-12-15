# Commands and actions (fire-and-forget)

**Purpose.** Give a chat deterministic, immediate in-band controls that fit LLM roleplay: user slash commands, quick replies, and commands/actions captured from model output. There is no tool-call negotiation: a command is parsed and executed once, returns a small visible result, and never becomes a second conversation loop. Provider tool calling may later be added as an opt-in adapter into the same registry, not as the primary mechanism.

Commands/action tags are synchronous in-band controls; queued LLM operations (send, regenerate, continue, party, cancel, image, guided) are owner **actions** submitted to the action queue in [streaming.md](streaming.md). Composer `/image` and `/party` commands submit those actions.

## Command system

- **One parser/registry** for `/name args`: each command declares name, argument grammar, contexts (composer, generated, rule/action only), gate/permission, handler, and result shape (row change, summary write, job start, message/toast). Unknown commands return a typed user error and never create a row. Aliases resolve in the registry; reserved names cannot be taken by quick replies.
- **Composer commands** (fire-and-forget, immediate feedback):
  - `/db get|set ...`: address committed rows only via selectors (`universe|user|party|<member>`, `turn|back|role|origin`); text bodies are capped and whitespace-normalized; result is a toast/row update. Never targets the uncommitted tail.
  - `/image` / `/img` with mode (scene/focus/raw/edit): starts an image job; variants anchor to the last image/turn.
  - `/party`: starts the R3 party-block operation (no new user row).
  - `/search [text]`: UI-local chat search; `/roll`: UI-local resolve to text before send.
  - `/lastreply` is rule/model-only (never composer): addresses the newest committed reply for the same owner/target.
- **Quick replies** are profile snippets with a unique `/shortcut`, optional category and order; inserting sends text or inserts text at the caret; reserved command names rejected. They are not commands unless their text parses as one.
- **Generated commands** come after the committed row: `<db>` action bodies (only when the chat toggle is on and target is not a party-generation request) and commands captured by response regex rules (e.g. a `<preplan>` rule writing `summary` through `/lastreply`). Any response regex rule can emit commands, so card/profile rule sets act as a safe declarative extension layer for transforms and simple data commands without model tools. Card extension definitions reserve targets in the same registry (e.g. `/store <ext> set|get`); captured or composer commands mutate validated, revisioned extension records via the extension manager ([extensions.md](extensions.md)). Commands execute once, after commit, and failures never fail the reply. Composer `/db` and generated `/db` share the same target/field validation.
- **Action tags** are the in-band transform layer: a registry of single-tag actions (tag, scope/gate, handler, stream-gate behavior). Registered tags are hidden during streaming by the stream gate, stripped from stored visible text, and their bodies dispatched after streaming; unknown tags stay visible. Handlers run in deterministic order; errors are collected in reply/attempt metadata. Handlers may contribute prompt blocks only through the contributor contract in [prompting.md](prompting.md).
- **Response transforms** run before storage: response regex rewrites raw generated text, collects commands, and supports capture-once and begin/end markers; the final provider response is authoritative and any hidden span already streamed is retracted correctly.

## Ownership

| Concern | Owner | Rule |
|---|---|---|
| Command registry, parser, dispatch, gates, results | action/command manager | one registry; deterministic order |
| Action tag registry, extraction, stream-gate hiding | action manager + reply stream gate | hidden spans never reach stored text |
| Response regex/command collection | prompting/regex | one compile/eval implementation |
| Command execution against committed data | action manager via owning chat/library manager | committed rows only; never during stream |
| Quick replies data | quick-reply manager | snippets; reserved names blocked |
| UI-local commands (`/search`, `/roll`) | UI command registry | client-side, no server mutation |

## Invariants

- Commands are fire-and-forget: one parse, one execution, one result; no model round-trip, no continuation state, no tool-call protocol.
- Commands never create chat rows unless they are a send; suppressed command/action output creates no row; failures never fail a committed reply.
- Unknown tags stay visible; registered tags never appear in stored visible text; command execution happens after commit and at most once.
- Actions never write chat rows or storage directly; they call the owning manager under the same guards as HTTP callers.
- One parser for generated and composer commands; UI-local commands never mutate server state.

## Failure modes

- Malformed tag body -> handler error recorded; visible text preserved where applicable.
- Unknown/denied/missing command target -> typed command error; the reply or user draft stays valid.
- Stream-gate miss -> the final response pass corrects text before commit and emits retraction counts.
- Duplicate generation -> command executed once after commit; replay never re-executes commands (D-083).

## Future hooks

- **D-111 `/db ext`:** namespaced chat extension rows (namespace, key, JSON value, updated_at), caps, namespace schemas, explicit prompt-exposure opt-in as its own contributor/budget rule.
- **D-052 action framework:** optional scripting seam (Risor), sandbox/context contract, handler ordering vs built-ins, new handlers (expressions, trackers, guided generation), streaming tag registration.
- **D-056 character expressions:** parse an expression trigger and select a tagged gallery image through the same registry.
- **D-119/D-031 websearch/retrieval:** optional tool adapter that dispatches into the command/action handlers; no change to fire-and-forget commands.
- LLM provider tool calling (if added later) is an opt-in adapter mapping tool calls to registered handlers; permissions/gates apply; commands remain usable without it.

## Dropped legacy

- Single strip-only action implementation; ad hoc command parsing outside the parser; action-writer blocks injected outside the contributor contract; command execution before commit; any requirement that the model use a tool protocol to trigger simple actions.
