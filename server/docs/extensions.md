# Card extensions (extension store)

Writing one by hand: [card-format.md](card-format.md).

**Purpose.** Let a universe card declare lightweight tracked data as an extension of that card: state extracted from chat/model output by the command/regex system, stored durably per chat in a scoped extension store, displayed to the user, and re-injected as current-state volatile tail data so it stays current without polluting history or the cached prefix. This is the program's traditional tooling layer: our process handles deterministic commands while the LLM only exposes markup (XML/action tags or regex-matched text).

## Model

- **Definition (card-owned content, profile DB):** a universe card may declare extensions `{ext_uid, namespaces/fields, commands?, init?, prompt?}`; `ext_uid` is stable within the card. Definitions are declarative content (namespace schemas, commands, labels/display hints); cards never carry executable code. `section` on namespaces is display metadata only; prompt ordering comes from `prompt.order` (contributor budget priority).
- **Validation ownership:** `extensions.ValidateDefinition`/`ValidateDefinitions` own the strict envelope, `ext_uid` presence/uniqueness, schema subset (at most 64 levels deep), init values, and caps; the universe hook delegates to them (nil-hook universe managers keep a structural ext_uid non-empty/unique fallback). Package validators default to `DefaultCaps`; `ValidateDefinitionWithCaps`/`ValidateDefinitionsWithCaps` and the manager's `ValidateDefinition`/`ValidateDefinitions`/`ValidDefinitions` use `Manager.SetCaps`. One shared cap arithmetic (`caps.go`) covers definition validation, `Set`, `checkCapsTx`, and `InitTx`; active-definition resolution uses manager caps when available.
- **Data (chat DB, extension store):** one generic table with compound key `(ext_uid, namespace, entry)` -- the same single-table compound-key pattern as UI state in profile DB ([ui-datastore.md](ui-datastore.md)). Value is JSON validated against the definition's schema for that namespace, plus `revision`, `created_at`, `updated_at`. Namespaces group records (e.g. `stats`, `inventory`, `state`); entries identify records, so one extension holds many rows without schema migrations.
- **Scoped, low-criticality data:** the extension store is deliberately a sandboxed data scope for card/command use, not a path to core state. Commands/regex rules may write it freely within schema/namespace rules and caps (rows/bytes per extension and per chat, row byte cap, transactional); it never writes chat rows, config, entities, or secrets, and core managers never interpret its rows. Core data remains behind owning managers with normal security.
- **Mutations:** the extension manager is the only SQL writer. Writes arrive through the reserved `/store <ext_uid> <namespace> <entry> get|set|delete ...` command over the shared command registry (composer or regex/action-captured); the registry parses the grammar once and passes a parsed `StoreCommand` to `Manager.ExecuteStore`. `/store` metadata tokens are individually capped at the command text cap; a `set` JSON value is preserved raw and bounded by the extension store caps (64 KiB canonical row cap, per-extension and per-chat row/byte caps) and the HTTP request body cap, not the 2048-rune command text cap. `/db ext` is the same command under the generic name. A definition command `{name, target, description?, args_schema?}` with a `target` namespace runs as `/<name> <entry> get|set|delete ...` in chats whose active card declares it (composer and generated); it is `/store` with `ext_uid` and namespace bound, and `args_schema` (same schema subset) checks its `set` values before the namespace schema. The name must be a free command name, unique in the definition; across definitions the first in card order wins. A command without `target` only documents the extension. Updates supply expected revision (compare-and-swap), are schema-validated, and never land partially. Response regex rules/action tags extract deterministic state from model output into commands after commit; no model tool-call protocol is required.
- **Change signal:** committed `/store` set/delete calls the manager's post-commit notifier with `scroll.Change{ChatID, Kind: ChangeExtension, RefID: ext_uid/namespace/entry}` and space publishes `chat.changed`; `get`, failed writes, and create/branch init/clone for a new chat id publish nothing; direct `Set`/`Delete` callers own their own post-commit notification.
- **Prompt injection:** a built-in extension contributor renders current stored records in the volatile tail each pull, after volatile history turns and before post instructions; definitions render in card order with declared namespaces in order and records under undeclared namespaces as sorted extra sections. `prompt.enabled: false` keeps an extension's records out of every prompt; `surfaces` narrows where they appear. Regenerated each pull, never appended to history, excluded from the prefix hash, bounded by contributor budget/surface rules. `ChangeExtension` is a no-op for scroll entries: extension-state changes never dirty entries or drop the prefix hash/response chain.
- **Text instead of a dump:** post instructions and transient lore can read single records with `{{= expression }}` ([command-expressions.md](command-expressions.md)); `prompt.enabled: false` then drops the full dump.
- **Display:** the State panel (`chat.state`) shows every record by default: field labels, lists as badges, the rest as text. A namespace can shape it with `display`, which is data for a fixed set of parts, so any UI can draw it and an imported card brings no markup or code:
  - `view`: `cards` (default), `table`, or `hidden`; `columns` chooses and orders the fields of both.
  - `meters`: `{"hp": {"max": 20}}` or `{"hp": {"max": "max_hp"}}` draws a number as a bar; both names are declared fields.
  - `actions`: up to 6 `{label, text}` buttons per record (40 and 500 characters). `{entry}` and `{field}` in the text stand for the record's values. A button only adds the text to the message box; the user reads and sends it.
  - Trusted renderers registered by the UI itself can replace the raw view in the Context panel. Records without a definition still show, marked as unseen by the model.
- **Lifecycle:** chat branch copies extension records; chat delete removes them; a chat that switches to another universe card gets that card's `init` records it does not have yet, and keeps the records of the card it left; card edits preserve records by ext_uid; card export/import carries definitions (data export optional/future); values follow the replies that wrote them (below).
- **Reply versions:** a write made by a reply (a generated command) records the value it replaced in `extension_change`, keyed by the row and that text of it. Selecting another version, regenerating, deleting the reply or its turn, and branching before it put the old values back, newest first, and the version then showing applies its own again. An edit keeps the reply's values; a continuation keeps them and adds its own. A value changed by hand since is left alone. When a later reply wrote the same entry, its value stays and its recorded old value is moved to what is left below it, so the undone write does not come back with it. A write that repeats the current value is recorded too, so the value stays when an older reply that set it is deleted. A new version that comes out with the text of an earlier one replaces what that text stored. Commands the user runs are not recorded. Export carries current values, not this history. The writes of a reply's hidden sections follow the reply they react to.

## Ownership

| Concern | Owner | Rule |
|---|---|---|
| Definitions (card content) | universe manager | declarative JSON; part of card revision; delegates envelope/duplicate/cap validation to extensions hook |
| Definition validation, caps arithmetic, store records, revisions/CAS, branch/init/delete hooks | extension manager (`caps.go` shared caps) | strict validation + single SQL writer; chat-scoped; one generic table |
| Commands/extraction | command/action manager + regex | registry parses `/store` once; post-commit; deterministic |
| Prompt block | prompting (volatile contributor) | current state only; tail; budgeted; excluded from prefix hash |
| Display spec validation | extension manager (`display.go`) | strict keys, bounded, fields must exist |
| Display | UI State panel (`state-view.ts`) | drawn from data; malformed parts fall back to text; no card code |

## Invariants

- One writer per record; durable updates compare expected revision/timestamp (CAS); schema-invalid, over-cap, or partial updates never land.
- Cap enforcement is shared (`RowBytes`/`ExtRows`/`ExtBytes`/`ChatRows`/`ChatBytes`) across definition validation, record writes, and init planning; over-cap errors carry `{limit, cap}` and map to 413.
- Extension data never enters chat rows/history; prompt presence is a regenerated volatile tail block from current records; tracked-value changes do not alter the prefix hash.
- The store never mutates core tables (chat rows, config, entities, secrets); it is a bounded low-criticality scope with caps.
- Definitions are content, never executable; commands are the mutation channel; no model tool protocol required.
- Branch copies and chat delete clears extension data with the chat; missing definitions preserve records safely; reads are side-effect-free.

## Failure modes

- Unknown extension/namespace/record/definition -> typed error; nothing written.
- Revision/timestamp mismatch -> 409 with current record; caller reloads/retries.
- Invalid value against schema or cap -> 400/413; no partial write.
- Definition missing after card edit -> records preserved, not injected, display falls back to the general view.
- Prompt budget pressure -> extension contributor trims/drops per contributor priority before instructions; over-budget is explicit.

## Future hooks

- Profile/entity-scoped extension storage reuses the compound-key store envelope; more display parts (formats, sorting/grouping); editing records by hand; card export/import with data; scenario-defined extensions.
- [Command expressions](command-expressions.md) use the same command/store registry; retrieval may query extension data.
- Physical per-extension tables (`ext_<uid>`) are not used by default; revisit only with a measured need after the generic table exists.
