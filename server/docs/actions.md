# Commands and actions (fire-and-forget)

**Purpose.** Give a chat deterministic, immediate in-band controls that fit LLM roleplay: user slash commands, quick replies, and commands/actions captured from model output. The regex/command system is the flexible deterministic non-blocking automation mechanism replacing tool calling: a command is parsed and executed once, returns a small visible result, and never becomes a second conversation loop. Provider tool calling is at most an optional future adapter into the same registry, never the primary mechanism.

Commands/action tags are synchronous in-band controls; queued LLM operations (send, regenerate, continue, party, cancel, image, guided) are owner **actions** submitted to the action queue in [streaming.md](streaming.md); `cancel` can name the action to stop (`action_id`). Composer `/image` and `/party` commands submit those actions.

## Command system

- **One parser/registry** for `/name args`: each command declares name, argument grammar, contexts (composer, generated, rule/action only), gate/permission, handler, and result shape (row change, summary write, job start, message/toast). Unknown commands return a typed user error and never create a row. Aliases resolve in the registry; the registry is the single reservation owner and every registered name and alias (built-ins and custom, including `/store`) cannot be taken by quick replies.
- **Composer commands** (fire-and-forget, immediate feedback):
  - `/db <scope> <target> <entry> [field] <value...>`: generic data command addressing committed records; current executor scope `chat`, target `turn` (committed chat rows; entry selectors `universe|user|party|<member>` owner and `turn|back|role|origin|lastreply`; fields `summary` and `compressed`); other scopes/targets return a typed error until a later owning executor registers them; text bodies keep the 2048-rune command text cap and whitespace normalization; result is a toast/row update; never targets the uncommitted tail. Composer and generated commands share one parser and target/field validation. `compressed <text>` sets what older history sends in place of the message, so a rule can keep a summary the model wrote itself; it must be shorter than the message ([companion.md](companion.md#stored-text)). From a card or the model it needs the chat setting `actions.toggles.texts`. `/db ext <ext_uid> <namespace> <entry> get|set|delete ...` is the `/store` command under the generic name: same parser, executor, and caps.
  - `/store <ext_uid> <namespace> <entry> get|delete | set|update|add [--rev <n>] <json>`: card extension record command; an entry name with spaces is a JSON string (`"healing potion"`), and a word that is not a whole one is taken as written; metadata tokens are individually capped at the command text cap while the raw `set` value is bounded by the extension store caps (row/extension/chat caps) and the HTTP request body cap, not the 2048-rune command text cap. Registry parses once and passes the parsed command to the store executor; results are record data plus toast. A command the active card declares with a `target` runs as `/<name> <entry> get|set|delete ...`: the registry binds its `ext_uid` and namespace and continues as `/store` ([extensions.md](extensions.md)). Registered names always win over declared ones.
  - Registered aliases over the generic data command keep common edits short (`/summary <turnID> <text>` for a row summary); context-aware aliases such as `/lastreply <identity> <text>` are generated/rule-only (never composer). An explicit identity resolves its newest committed reply; `self`/`@` resolves the row committed from the output that carried the command (`ReplyContext.RowID`), and an output with no committed row (suppressed, for example only a `<preplan>`) returns a validation error instead of touching an earlier reply. The same rule rejects relative `/db` turn selectors in a suppressed output; exact turn ids and user rows stay addressable.
  - `/if <condition> :: /<command> [:: /<other command>]`, `/<command> ;; /<command>` for several in order, `/calc <expression>`, and `{{= expression }}` in the arguments of any command ([command-expressions.md](command-expressions.md)).
  - `/expression [turn=<id>] <name>|none`: the feeling a reply shows ([expressions.md](expressions.md)).
  - `/reword [turn=<id>] [<what to change>]`: a second model writes the reply again as another swipe ([rewording.md](rewording.md)).
  - `/background` and `/scene`: the picture behind the messages ([backgrounds.md](backgrounds.md)).
  - `/music`: the music behind the chat ([music.md](music.md)).
  - `/choices [turn=<id>] <a> | <b>|none`: the answers offered under a reply ([choices.md](choices.md)).
  - `/image` / `/img` with mode (scene/focus/raw/edit): submits chat owner action type `image` through the production `commands.ActionQueue` (`generation.Manager` adapter wired at space composition; arguments parsed per the action payload grammar); result is `job_start` (`ResultKindJobStart` with `{action_id, job_id, type, state}`), never `not_configured`; variants anchor to the last image/turn. `/party`: submits chat action type `party` (R3 block, no new user row), same result shape and async execution. Both commands accept composer, generated, and rule contexts (response seeds emit `/image`; generated failures are recorded and never fail the reply).
  - `/search [text]`: UI-local chat search; `/roll`: UI-local resolve to text before send.
- **Quick replies** are profile snippets with a unique `/shortcut`, optional category and order; inserting sends text or inserts text at the caret; reserved command names rejected by the command registry (the single reservation owner, including custom commands and aliases). They are not commands unless their text parses as one.
- **Generated commands** come after the committed row in fixed order: commit visible text -> collect/execute commands + action-tag handlers once under owner ctx -> append terminal job event -> release live action. `<db>` action bodies run only when chat settings `actions.toggles.db` is absent (default true) or true, and the operation is not party generation; explicit false disables; response regex rules emit commands (shipped profile seeds `image_tag` -> `/image $1`, `music_tag` -> `/music $1`, `preplan_summary` -> `/lastreply self $1`, and, off, `reword_replies` -> `/reword`; preview never auto-executes commands). Any response regex rule can emit commands, so card/profile rule sets act as a safe declarative extension layer for transforms and simple data commands without model tools. Card extension records mutate through `/store`, `/db ext`, or a command the card declares ([extensions.md](extensions.md)). Commands execute once, after commit (also when cancel/failure leaves no committed visible text), and failures never fail the reply (recorded in outcome/job view); replay never re-executes. Composer `/db` and generated `/db` share the same parser and target/field validation.
- **Action tags** are the in-band transform layer: a registry of single-tag actions (tag, scope/gate, handler, stream-gate behavior). Registered tags are hidden during streaming by the stream gate, stripped from stored visible text, and their bodies dispatched after streaming; unknown tags stay visible. A tag can pass its body to one command (`<expression>`), and an inline tag left open loses the rest of its line instead of showing, and the body of a tail tag left open (`<choices>`) is the rest of the reply. Handlers run in deterministic order; errors are collected in reply/attempt metadata. Handlers may contribute prompt blocks only through the contributor contract in [prompting-blocks.md](prompting-blocks.md).
- **Response transforms** run before storage: response regex rewrites raw generated text, collects commands, and supports capture-once and begin/end markers (with both, the first match in each marked part counts, so a reply can ask for two pictures); the final provider response is authoritative and any hidden span already streamed is retracted correctly.

## Ownership

| Concern | Owner | Rule |
|---|---|---|
| Command registry, parser, dispatch, gates, results, reserved names | action/command manager | one registry; sole reservation owner (`Registry.ValidateShortcut`/`ReservedNames`); deterministic order |
| Action tag registry, extraction, stream-gate hiding | action manager + reply stream gate | hidden spans never reach stored text |
| Response regex/command collection | prompting/regex | one compile/eval implementation |
| Command execution against committed data | action manager via owning chat/library manager | committed rows only; never during stream |
| Quick replies data | quick-reply manager | snippets; shortcut validation delegates to command registry (default registry when no hook) |
| UI-local commands (`/search`, `/roll`) | UI command registry | client-side, no server mutation |

## Invariants

- Commands are fire-and-forget: one parse, one execution, one result; no model round-trip, no continuation state, no tool-call protocol.
- Side work never holds up the story: what a command starts (a picture, a voice) is a job of its own beside the chat. The model never waits for its result, and its failure or delay changes no reply.
- Commands never create chat rows unless they are a send; suppressed command/action output creates no row; failures never fail a committed reply.
- Unknown tags stay visible; registered tags never appear in stored visible text; command execution happens after commit and at most once.
- Actions never write chat rows or storage directly; they call the owning manager under the same guards as HTTP callers.
- One parser for generated and composer commands; UI-local commands never mutate server state.

## Failure modes

- Malformed tag body -> handler error recorded; visible text preserved where applicable.
- Unknown/denied/missing command target -> typed command error; the reply or user draft stays valid.
- Stream-gate miss -> the final response pass corrects text before commit and emits retraction counts.
- Duplicate generation -> command executed once after commit; replay never re-executes commands.

## Future hooks

- **New handlers** (trackers, guided generation), handler ordering against built-ins, and streaming tag registration go through the same registry; [command expressions](command-expressions.md) stay an expression language, not a script engine.
- **Web search and retrieval:** optional tool adapter that dispatches into the command/action handlers; no change to fire-and-forget commands.
- LLM provider tool calling (if added later) is an opt-in optional future adapter mapping tool calls to registered handlers; permissions/gates apply; commands remain usable without it and are never replaced as the mechanism.
