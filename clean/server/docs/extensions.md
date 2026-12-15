# Card extensions (extension store)

**Purpose.** Let a universe card declare lightweight tracked data as an extension of that card: state extracted from chat/model output by the command/regex system, stored durably per chat in a scoped extension store, displayed to the user, and re-injected as current-state volatile tail data so it stays current without polluting history or the cached prefix. This is the program's traditional tooling layer: our process handles deterministic commands while the LLM only exposes markup (XML/action tags or regex-matched text).

## Model

- **Definition (card-owned content, profile DB):** a universe card may declare extensions `{ext_uid, namespaces/fields, commands?, init?, display?}`; `ext_uid` is stable within the card. Definitions are declarative content (namespace schemas, command targets, labels/display hints); cards never carry executable code.
- **Data (chat DB, extension store):** one generic table with compound key `(ext_uid, namespace, entry)` -- the same single-table compound-key pattern as UI state in profile DB ([ui-datastore.md](ui-datastore.md)). Value is JSON validated against the definition's schema for that namespace, plus `revision`, `created_at`, `updated_at`. Namespaces group records (e.g. `stats`, `inventory`, `state`); entries identify records, so one extension holds many rows without schema migrations.
- **Scoped, low-criticality data:** the extension store is deliberately a sandboxed data scope for card/command use, not a path to core state. Commands/regex rules may write it freely within schema/namespace rules and caps (rows/bytes per extension and per chat, row byte cap, transactional); it never writes chat rows, config, entities, or secrets, and core managers never interpret its rows. Core data remains behind owning managers with normal security.
- **Mutations:** the extension manager is the only SQL writer. Writes arrive through registered commands (composer or regex/action-captured, e.g. `/store <ext_uid> <namespace> <entry> set|get|delete ...` or definition-declared command names); updates supply expected revision (compare-and-swap), are schema-validated, and never land partially. Response regex rules/action tags extract deterministic state from model output into commands after commit; no model tool-call protocol is required.
- **Prompt injection:** a built-in extension contributor renders current stored records (per definition's namespace/section metadata) in the volatile tail each pull, after volatile history turns and before post instructions; regenerated each pull, never appended to history, excluded from the prefix hash, bounded by contributor budget/surface rules.
- **Display:** the UI renders a generic table/field viewer from declarative definition metadata by default; richer views are trusted UI/companion-registered renderers keyed by definition type, never code shipped in cards. Missing definitions show a basic/raw fallback and are not injected.
- **Lifecycle:** chat branch copies extension records; chat delete removes them; card edits preserve records by ext_uid; card export/import carries definitions (data export optional/future); row edits/history rewrites never alter extension records.

## Ownership

| Concern | Owner | Rule |
|---|---|---|
| Definitions | universe manager (card content) | validated declarative JSON; part of card revision |
| Records, schema validation, revisions/CAS, caps, branch/delete hooks | extension manager | single SQL writer; chat-scoped; one generic table |
| Commands/extraction | command/action manager + regex | registry targets; post-commit; deterministic |
| Prompt block | prompting (volatile contributor) | current state only; tail; budgeted; excluded from prefix hash |
| Display metadata/rendering | card definition + trusted UI registry | basic table default; no card code execution |

## Invariants

- One writer per record; durable updates compare expected revision/timestamp (CAS); schema-invalid, over-cap, or partial updates never land.
- Extension data never enters chat rows/history; prompt presence is a regenerated volatile tail block from current records; tracked-value changes do not alter the prefix hash.
- The store never mutates core tables (chat rows, config, entities, secrets); it is a bounded low-criticality scope with caps.
- Definitions are content, never executable; commands are the mutation channel; no model tool protocol required.
- Branch copies and chat delete clears extension data with the chat; missing definitions preserve records safely; reads are side-effect-free.

## Failure modes

- Unknown extension/namespace/record/definition -> typed error; nothing written.
- Revision/timestamp mismatch -> 409 with current record; caller reloads/retries.
- Invalid value against schema or cap -> 400/413; no partial write.
- Definition missing after card edit -> records preserved, not injected, display falls back to raw/basic table.
- Prompt budget pressure -> extension contributor trims/drops per contributor priority before instructions; over-budget is explicit.

## Future hooks

- Profile/entity-scoped extension storage reuses the compound-key store envelope; richer declarative display (columns, formats, sorting/grouping); card export/import with data; scenario-defined extensions.
- **D-111 `/db ext`** and **D-052** scripting map into the same command/store registry; **D-119/D-031** retrieval may query extension data; **D-056** expressions can read/write through the same commands.
- Physical per-extension tables (`ext_<uid>`) are not used by default; revisit only with a measured need after the generic table exists.

## Dropped legacy

- Ad hoc JSON/meta blob tracking for card state; per-card dynamic tables; arbitrary code components in cards; state appended as chat rows/history.
