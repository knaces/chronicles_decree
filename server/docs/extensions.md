# Card extensions (extension store)

Writing one by hand: [card-format.md](card-format.md).

**Purpose.** Let a universe card declare lightweight tracked data as an extension of that card: state extracted from chat/model output by the command/regex system, stored durably per chat in a scoped extension store, displayed to the user, and re-injected as current-state volatile tail data so it stays current without polluting history or the cached prefix. This is the program's traditional tooling layer: our process handles deterministic commands while the LLM only exposes markup (XML/action tags or regex-matched text).

## Model

- **Characters** may declare the same; what differs is on [ddecr_party.22](../../.chronicles_code/designs/ddecr_party.md).
- **Definition (card-owned content, profile DB):** a universe card may declare extensions `{ext_uid, namespaces/fields, displays?, commands?, init?, prompt?}`; `ext_uid` is stable within the card. Definitions are declarative content (namespace schemas, commands, displays); cards never carry executable code. `section` on namespaces is display metadata only; prompt ordering comes from `prompt.order` (contributor budget priority).
- **Validation ownership:** `extensions.ValidateDefinition`/`ValidateDefinitions` own the strict envelope, `ext_uid` presence/uniqueness, schema subset (at most 64 levels deep), init values, and caps; the universe hook delegates to them (nil-hook universe managers keep a structural ext_uid non-empty/unique fallback). Package validators default to `DefaultCaps`; `ValidateDefinitionWithCaps`/`ValidateDefinitionsWithCaps` and the manager's `ValidateDefinition`/`ValidateDefinitions`/`ValidDefinitions` use `Manager.SetCaps`. One shared cap arithmetic (`caps.go`) covers definition validation, `Set`, `checkCapsTx`, and `InitTx`; active-definition resolution uses manager caps when available.
- **Data (chat DB, extension store):** one generic table with compound key `(ext_uid, namespace, entry)` -- the same single-table compound-key pattern as UI state in profile DB ([ddecr_storage.27](../../.chronicles_code/designs/ddecr_storage.md)). Value is JSON validated against the definition's schema for that namespace, plus `revision`, `created_at`, `updated_at`. Namespaces group records (e.g. `stats`, `inventory`, `state`); entries identify records, so one extension holds many rows without schema migrations.
- **Scoped, low-criticality data:** the extension store is deliberately a sandboxed data scope for card/command use, not a path to core state. Commands/regex rules may write it freely within schema/namespace rules and caps (rows/bytes per extension and per chat, row byte cap, transactional); it never writes chat rows, config, entities, or secrets, and core managers never interpret its rows. Core data remains behind owning managers with normal security.
- **Mutations:** the extension manager is the only SQL writer. Writes arrive through the reserved `/store <ext_uid> <namespace> <entry> get|set|update|add|delete ...` command over the shared command registry (composer or regex/action-captured); the registry parses the grammar once and passes a parsed `StoreCommand` to `Manager.ExecuteStore`. `/store` metadata tokens are individually capped at the command text cap; a `set` JSON value is preserved raw and bounded by the extension store caps (64 KiB canonical row cap, per-extension and per-chat row/byte caps) and the HTTP request body cap, not the 2048-rune command text cap. `/db ext` is the same command under the generic name. A definition command `{name, target, description?, args_schema?}` with a `target` namespace runs as `/<name> <entry> get|set|update|add|delete ...` in chats whose active card declares it (composer and generated); it is `/store` with `ext_uid` and namespace bound, and `args_schema` (same schema subset) checks the value to store before the namespace schema. The name must be a free command name, unique in the definition; across definitions the first in card order wins. A command without `target` only documents the extension. Updates supply expected revision (compare-and-swap), are schema-validated, and never land partially. Response regex rules/action tags extract deterministic state from model output into commands after commit; no model tool-call protocol is required.
- **Changes instead of values:** `update` replaces only the given fields of an entry, at any depth (`null` removes one). `add` goes by what is stored: it sums numbers, appends an item to a list, takes out one written with a leading `-`, and passes the fields of an object on. So a model writes `hp -4` and does no sums (`amend.go`).
  - A list keeps equal items as one with a count, `sword x2`; `x2` or `(2)` after a name and `2x` or `2` before it are read as a quantity. Names compare without case, spacing, and a plural s. A removal also takes the one item that nearly has the name (the fuzzy rule of lore keywords); with several or none, nothing changes.
  - A number field can have `min` and `max`: a number, or the field of the entry that holds it. Every write stops there (`bounds.go`), before the schema is checked. `"++5"` and `"--5"` in an `add` change the field that holds the max; a max below the value takes the value along.
  - **Pictures:** a field of type `image` holds one picture and `images` a list, each as an id or as tags. The name is stored, and the picture is looked up when it is shown: an id in every gallery, for the values of a character in its own first; tags in the gallery of the character the entry is named after, then in the card's; an entry that is no character may use all. `add` puts a picture in a list once, `-` before it takes it out, and adding nothing (`null`, a search without a result) changes nothing. `GET /chats/{id}/extensions` lists as `pictures` what the names stand for; a name without a picture shows as text.
  - Picture fields are for the person who plays. They are left out of the values a model gets; a card that wants them there writes them itself with `{{= }}`.
  - An entry without a value starts from the `default` of its fields, and an `init` entry gets it for the fields it leaves out.
- **Change signal:** committed `/store` writes call the manager's post-commit notifier with `scroll.Change{ChatID, Kind: ChangeExtension, RefID: ext_uid/namespace/entry}` and space publishes `chat.changed`; `get`, failed writes, and create/branch init/clone for a new chat id publish nothing; direct `Set`/`Delete` callers own their own post-commit notification.
- **Prompt injection:** a built-in extension contributor renders current stored records in the volatile tail each pull, after volatile history turns and before post instructions; definitions render in card order with declared namespaces in order and records under undeclared namespaces as sorted extra sections. `prompt.enabled: false` keeps an extension's records out of every prompt; `surfaces` narrows where they appear. Regenerated each pull, never appended to history, excluded from the prefix hash, bounded by contributor budget/surface rules. `ChangeExtension` is a no-op for scroll entries: extension-state changes never dirty entries or drop the prefix hash/response chain.
- **Text instead of a dump:** post instructions and transient lore can read single records with `{{= expression }}` ([ddecr_chat.46](../../.chronicles_code/designs/ddecr_chat.md)); `prompt.enabled: false` then drops the full dump.
- **Displays:** the card lists what the State panel (`chat.state`) shows. Each display names one namespace; data no display names stays out of the panel, and the Context panel still lists it. A card without the list shows every record in the general way: field labels, lists as badges, nested values grouped under their name. A display is data for a fixed set of parts, so any UI can draw it and an imported card brings no markup or code:
  - `layout` draws each entry the card's own way: a few HTML tags and `{{= }}` expressions that the server reads into a tree, never markup for the browser ([ddecr_library.19](../../.chronicles_code/designs/ddecr_library.md)).
  - `name`, `data` (the namespace), `label`, and `show`: open by default unless `false`. A chat whose card has an open display starts with the State panel open.
  - `view`: `cards` (default) or `table`; `fields` chooses and orders the fields of both. A number with a `max` is drawn as a bar.
  - `actions`: up to 6 `{label, text}` buttons per record (40 and 500 characters). `{entry}` and `{field}` in the text stand for the record's values. A button only adds the text to the message box; the user reads and sends it.
  - Every value can be edited in place. The edit keeps the value's type, passes the revision it was read at, and runs as a `/store ... set`; it is off while a reply is being written.
  - Trusted renderers registered by the UI itself can replace the raw view in the Context panel. Records without a definition still show, marked as unseen by the model.
- **Lifecycle:** chat branch copies extension records; chat delete removes them; a chat that switches to another universe card gets that card's `init` records it does not have yet, and keeps the records of the card it left; card edits preserve records by ext_uid; card export/import carries definitions (data export optional/future); values follow the messages they changed with (below).
- **Values belong to a message:** a message that changes values keeps the full set of values as it is after it in `extension_dataset`, per version of its text: the reply that wrote them, or the newest message when the user did (a typed command or an edit in the panel). The store holds the set of the newest message that has one. Selecting another version, regenerating, deleting, moving, and branching load that set again, so a new version starts from the values of the message before and an `add` never counts twice. A value corrected by hand goes with the version it was corrected on and returns with it.
  - While the chat holds only its opener, a change by the user changes the starting values, and nothing takes it back.
  - A turn that is written again hands each new reply the sets of the reply it replaces, matched like the variants by who speaks, never by the text alone. A reply that nobody replaces hands on nothing.
  - Only the newest set counts. Deleting or rewriting an older message changes nothing while a later one has a set.
  - An edit of the text keeps the message's values; a continuation keeps them and adds its own. What a reply or section without visible text writes belongs to the newest message at that time, like a change by the user.
  - A new version that comes out with the text of an earlier one replaces what that text stored. Export carries current values, not the sets of each message.

## Ownership

| Concern | Owner | Rule |
|---|---|---|
| Definitions (card content) | universe manager | declarative JSON; part of card revision; delegates envelope/duplicate/cap validation to extensions hook |
| Definition validation, caps arithmetic, store records, revisions/CAS, branch/init/delete hooks | extension manager (`caps.go` shared caps) | strict validation + single SQL writer; chat-scoped; one generic table |
| Commands/extraction | command/action manager + regex | registry parses `/store` once; post-commit; deterministic |
| Prompt block | prompting (volatile contributor) | current state only; tail; budgeted; excluded from prefix hash |
| Finding a picture by id or tags | `internal/pictures`; the galleries of a chat: `internal/space` (`picture_hooks.go`) | read only; shared with `/expression` |
| Display list validation | extension manager (`display.go`) | strict keys, bounded, namespace and fields must exist |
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

- Profile/entity-scoped extension storage reuses the compound-key store envelope; sorting; card export/import with data; scenario-defined extensions.
- [Command expressions (ddecr_chat.46)](../../.chronicles_code/designs/ddecr_chat.md) use the same command/store registry; retrieval may query extension data.
- Physical per-extension tables (`ext_<uid>`) are not used by default; revisit only with a measured need after the generic table exists.
