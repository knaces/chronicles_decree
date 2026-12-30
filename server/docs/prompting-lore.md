# Lore: entries, triggers, budgets, placement

**Purpose.** Inject relevant insertion entries into a prompt by trigger evaluation, placement, and budgets, without breaking on imperfect stored data. One insertion spec serves lorebook entries, character sheet blocks, and author/starred entries; evaluation is deterministic per pull and surface-aware from the start.

Elsewhere: the lorebook of a chat, starred entries and changes to shared entries in [chat-lorebook.md](chat-lorebook.md); the lore budget, selection and living appends in [lore-budgets.md](lore-budgets.md).

## Insertion foundation

- One insertion spec shared by lorebook entries, character sheet blocks, and author/starred entries: description, keywords/triggers, priority/order, surfaces/scope, transient/budget, recursion; per-variant defaults with hidden advanced overrides. Instruction sets are structural instructions, never insertion entries ([prompting-blocks.md](prompting-blocks.md)).
- Lore entries live in books owned by a home: `G1` chat, `G2` universe, `G4` user, `G5` character sheet (`G3` reserved). Chat resolution order: G1 the chat's own lorebook -> G2 active card embedded lore -> G4 user books, then G5 character sheet entries.
- Profile lore resolution (`space/prompt_resolve.go`): G2 comes from active card `data.lorebook` ordered position then key with sequential card ids and `Self` = card display name; G4 comes from the user books attached to the chat (`lorebook.refs` creation snapshot, in attachment order, sequential ordinal view ids) with literal `{{self}}`; missing attached books are skipped and malformed stored entries are skipped.
- Entry fields: description, keywords, trigger methods/scope, turn type (user|universe|any), probability, probability gate, sticky, cooldown, cadence, match depth/token window, recursion settings, transient flag, ignore-budget flag, priority, enabled, surfaces, relevance, and `note`: the creator's notes, for people and never in a prompt.
- Field defaults: `description` required; `priority=1000`, `match_turns=4`, `match_token_window=2000`, `turn_type=any` (the AI's messages count too), `transient=false`, `ignore_budget=false`, `probability_gate=false`, `word_order=any_order`, `relevance=false`, `sticky=0`, `cooldown=0`; probability `0..100`; invalid values rejected at write.
- Trigger `scope` selects where to scan/look (chat rows, active instructions, rendered party, joined lore), limited to the last `match_turns` messages, or further back until `match_token_window` tokens are read; `surfaces` selects which prompt surfaces the entry may be placed in: none named is all of them, and `self` alone, for an entry of a character or about one, is only the requests that write that character's own reply. They are independent; per-surface evaluation and budgets never share pending state.
- An entry of an attached book that repeats an entry of the card's lorebook (same key and content) is left out, so a copy of that lorebook is not sent twice. A character that came with the universe has lore only through its library sheet, once per sheet.
- `toggles.lorebook` leaves out the chat's own (`chat`) and the G2 lorebook (`universe`) when the chat switched them off, `toggles.lore_entries` single G2, G4 and G5 entries ([chat.md](chat.md)). G5 covers every attached party member, muted or not ([party.md](party.md)).
- Malformed stored entries are skipped, never break prompt assembly. Universe/character-authored text expands `{{self}}`; chat/user books leave it literal.

### Variant defaults

| Variant | Defaults | Notes |
|---|---|---|
| Character `description` | enabled, every turn, chat + active party | G5 block synthesized into the same lore pipeline; its entry also carries `appearance` and `personality` |
| Character lorebook (`entries`) | those of any lorebook entry | G5; same list and form as the lorebook of a universe |
| Character `appearance`/`personality` | part of the `description` entry (`CharacterSheet.LoreText`), under its triggers, switch and edits, also when the description itself is empty | Sent again when the AI writes the character (party call, universe reaction to it), and `appearance` in picture prompts, also while the description is off. The repeat is on purpose: close to the end it reinforces who the character is, in short and long contexts alike, always with the current text. The longer description is never repeated ([decision](../../docs/DESIGN.md)). `CharacterSheet.ScopedTexts` holds the scopes, without a user setting |
| Character `example` | before the member's first reply | Never lore; how long it stays is `scroll.examples.mode` ([prompting-examples.md](prompting-examples.md)). Profile `prompting.party.example` is a separate text for every party call |
| Starred entries | entries of any lorebook the chat uses (no fixed cap; no second content store) | Add note makes a transient, ignore-budget, every-turn G1 entry placed in the tail, with the next free priority from 2000 up in steps of 100 (edits never affect the prefix cache); it becomes normal lore by changing those settings; a star whose entry is gone resolves `missing` (remove-only) |

## Trigger evaluation

- `enabled:false` never evaluates (absolute).
- Methods combine with OR, evaluated in order: cadence -> keyword -> probability; first satisfied wins. Relevance comes after all of them (below). Entries with neither keywords nor relevance never read the chat.
- **Keywords** are a list, and any one item is enough. An item found as written (any case) always matches. `word_order` says how else an item of several words may: `any_order` (default) needs all its words anywhere in the searched text, `in_order` needs them in that order with others allowed between, `phrase` nothing else, and `any_word` makes every word a keyword of its own, for names such as "Mira Voss". The first two leave out stop words such as "the"; `any_word` counts them. `fuzzy` accepts close spellings of each word (of 5 letters or more) and never changes the order. A recursion pass takes only the phrase, because it reads all entries that joined at once and loose words are found in that much text by accident.
- **Cadence 1 is the only "always".** The user's words: "Always injected already has a method, cadence 1 aka every turn", and "if all triggers are missing, it is effectively disabled". An entry with no method on never joins; the editor says so in one quiet line and still saves it. A new entry has `on_turn_count: 1`. One written without `on_turn_count` and without any other method (a card file, an import, an older database) gets 1 when it is read, so it goes on as before; an explicit 0 stays off.
- Cadence fires on the configured interval using the zero-based main-response index (greeting = 0).
- Probability rolls at most once per pull, never during recursion, and a pull that turns from an append into a rebuild keeps its rolls; a hit makes the entry transient. Transient entries always stay transient and roll probability first (a failed roll falls through to keywords).
- `probability_gate: true` (needs `probability`) turns probability into a filter: the entry rolls once at the start of the pull, a failed roll keeps it out of the whole pull, and a passed roll leaves cadence/keywords (recursion included) to decide. With no other method the gate alone decides: a passed roll is what brings the entry in.
- **Stay and cooldown** are for entries that come and go: `transient` ones and those with a chance above 0. `sticky: N` keeps an entry for the N turns after the one it fired on, triggered or not; triggering meanwhile does not extend it. `cooldown: N` is a blocker: for the N turns after that, nothing fires the entry. Then only text written after those turns can; what it fired on and what was written meanwhile is used up, also inside `match_turns`. No chance is rolled on either kind of turn. Text that does not belong to a turn (instructions, the rendered party) is never used up.
- On ordinary lore both are kept in the spec and ignored: it stays in the prompt once sent, so there is nothing to keep or to hold back, and a cooldown could only drop it at a rebuild. No cooldown exists for ordinary lore, and setting one never makes an entry transient: both would surprise.
- A turn is one universe main response, the greeting included; its reactions to the party belong to that turn. In a free-form party, where it writes no main responses, every turn of the world counts. Firing counts from the turn it happened on, so a regenerate starts from the same state; chances are rolled again then. Only the last prompt made for a reply counts: an entry the first try had and the regenerate missed has not fired. Speakers of one turn share this state, and one that missed the entry leaves what another had. An entry dropped by the budget has not fired, and previews never count. An entry in cooldown has not triggered, so `ignore_budget` does not force it in.
- Gated entries, and entries with a chance that stay or cool down, are always transient, whatever `transient` says, so none can change the cached prefix. The editor says so.
- This state is transient: the scroll engine keeps the turns an entry fired on per entry, chat, and surface in memory. Each belongs to the main response of its turn: deleting or moving other turns changes nothing about how many remaining turns it stays or rests, and it is forgotten with that response. It survives rebuilds and connection changes, and starts empty in a branch or copied chat and after a restart. It follows the stored entry, so adding or moving other entries keeps it.
- Recursion: keyword-only passes scan text activated by prior passes; `recursion_only` entries read only that text, whatever their scan scope says (a keyword in the chat is not another entry), require keywords, and cannot combine probability/cadence; later passes never re-test chosen entries; max recursion is bounded by config.
- Scan scope is explicit: chat rows plus the message being sent (`MainText`, scanned as the newest user turn on rebuild and append, so a send and a later regenerate trigger the same lore; never added to history) (bounded by match turns and token window, filtered by turn type/role), active instructions, rendered party, joined lore. Joined lore (`lorebooks`, "Other lore entries" in the editor) is the text of the entries that joined earlier in the same pull, so it is read by recursion passes only; an entry that is off or stayed out, and the entry's own text, never count.

### Matching by meaning

For entries with relevance on, a model can add a second ranking. It is off until the administrator allows it (app `vectors.allowed`).

- The model is the profile's embedding connection (`vectors.connection_id`), else the companion's (app `vectors.model`: `small-english` or `small-multilingual`).
- The last two messages the entry scans and the entry's passages (name, then text) are compared by cosine. An entry qualifies when its closest pair reaches the model's threshold and is at least 0.8 of the closest entry's: the connection's `min_similarity` (default 0.4), or the companion model's fixed one.
- BM25 and meaning are joined by reciprocal rank, `1/(60+rank)` summed over both; an entry either ranking has can join.
- Vectors are made before the engine locks a pull and kept per model in `<data>/vectors`, keyed by a hash of the text. Up to 16 new passages are embedded in the pull; more are embedded in the background and count from a later pull.
- A model that fails or takes more than 4 seconds is left alone for 30 seconds, and matching goes on with keywords and BM25. `GET /profile/vectors` says whether it works and what is missing.

The companion thresholds were measured with the real models on 11 short and long English entries, 18 messages that name their subject in other words, and 12 messages about nothing in the lore:

| Model | Threshold | Right entry found | Entries brought by an unrelated message, on average |
|---|---|---|---|
| `small-english` | 0.22 | 15 of 18 | 0.33 |
| `small-multilingual` | 0.80 | 9 of 18 | 0.08 |

For English lore the English model is clearly better. The set is small and made for the test, not taken from real chats; the connection default of 0.4 is not measured.

## Placement and rendering

- An entry renders as its tag line (`[G1,R4]`) then its text, so an update can name the entry it replaces. Character entries carry no tag line: the `Character / Name:` heading identifies them, and their tag is a storage id.
- Static/baked entries render once at rebuild (grouped references section, order group -> priority -> read order, so entry 10 follows entry 9; the transient block orders priority -> group -> read order; the order of the stars settles equal priorities of starred entries); living entries append or update on later turns, each placed after the last history turn at the pull that triggered it and kept there until the next rebuild (if that turn is deleted, the append moves to the end of the history once); transient entries render in the transient section every pull (order priority -> tag) and re-evaluate/reroll on regeneration.
- Tags (`[G#,R#]`) identify entries; baked/appended entries never repeat in transient. Rendering and trigger matching both use the description.
- **Compression:** lore is instructions and reference text, so nothing compresses it on its own and an entry holds one text. To shorten an entry, `POST /compression/preview` returns the server engine's compression of a text and stores nothing; the editor shows it for correction and saves it through the ordinary entry update. There is no version history to restore the longer text from.
- Surfaces: each entry declares which prompt surfaces it participates in; evaluation and budget state are per surface.

## Ownership

| Concern | Owner | Rule |
|---|---|---|
| Entry storage, homes, resolution | lorebook manager + character/chat managers | books/entries and the lorebook of each chat; sheet/starred rows resolved through one lore pipeline |
| Trigger evaluation, selection, placement, budgets | prompting | read-only per pull |
| Token accounting | scroll | ceiling derived from scroll budget |
| Import/export/copy | lorebook manager + library | bundle/shared formats; chat-to-user copy |

## Invariants

- One insertion spec and per-variant defaults; the description and lorebook of a character and starred entries never fork insertion logic.
- Explicit `enabled:false` never fires; OR semantics never become AND; only cadence 1 is always, and an entry with every method off stays out.
- Probability (trigger or gate) rolls at most once per pull and never in recursion; transient rerolls per pull.
- An entry stands in one place at a time (baked, appended or transient), by stored identity; trigger matching uses original text; rendering uses effective text.
- Malformed entries skipped; lore never writes chat rows. Baked deletes, book replacement, and MCW-forcing append/transient/lorebook overage force a rebuild.
- Rebuild and append run the same evaluation over the same text, recursion included, and agree.

## Failure modes

- Over budget within MCW -> deferred living append or skip; MCW overage -> rebuild; ignore-budget still bounded by MCW.
- Corpus mismatch -> one corpus both paths; empty corpus is legal.
- Stale baked text after edit -> update event appends or rebuilds per rule.
- Invalid recursion config -> rejected at validation or skipped at runtime.

## Future hooks

- **Retrieval** ([plan](../../docs/plans/retrieval.md)): corpus source, top-N/threshold score semantics, vector index owner, websearch tool seam; display rules never change lore evaluation.
