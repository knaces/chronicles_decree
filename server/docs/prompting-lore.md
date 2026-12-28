# Lore: entries, triggers, budgets, placement

**Purpose.** Inject relevant insertion entries into a prompt by trigger evaluation, placement, and budgets, without breaking on imperfect stored data. One insertion spec serves lorebook entries, character sheet blocks, and author/starred entries; evaluation is deterministic per pull and surface-aware from the start.

## The lorebook of a chat, and what it takes from others

The user's words: "Chat existing as it's own lorebook make it easier to add/change entries with purposeful temporary scope. Notes exist on top of this as a simple system using starred entries." "Universe lore locked means they can't adjust it to the chat if they wanted to when user choice should always be king." "Starring itself is just a quick access." On the name: "let's rename Notes as 'Starred' since it is clearer. Keep the button as 'Add note' however since it is just a lore entry with defaults that make sense for a note system."

- **Every chat has exactly one lorebook of its own**, from its creation on, also while it is empty. What is added in a chat goes there.
- **Starred is a view, not a system.** It lists the lorebook entries with a star. The star is quick access and nothing else: it copies nothing and changes no setting, and an entry stays where it is when its star goes. "Add note" makes an entry of the chat's lorebook that is transient, ignores the budget and is always active, and stars it. All its settings can be changed like those of any entry, so it can join by a chance or a keyword.
- **A normal entry is not meant for constant edits,** since each edit adds another updated copy to the prompt. The interface says so the first time a profile stars one, offers to switch it to transient, and never says it again.
- **The universe's lorebook and attached library lorebooks are referenced, not copied.** The chat lays its own changes over them (`lorebook.changes`, by `card:<entry id>` or `book:<entry id>`), by four rules:
  1. A change is a patch: only the fields changed in the chat, laid over the entry as its lorebook has it now. The rest follows the lorebook.
  2. An entry removed in the chat stays removed, whatever happens to its lorebook: an edit, an update, a reset or a new import. Only the user brings it back.
  3. A change lives in the chat and never reaches the card or the library.
  4. The interface says which of the two is edited. The panels of a chat change only that chat; the Library and Settings change the definition for every chat. A panel links there and has no second editor for it.
- **A changed entry never disappears without a word.** The change keeps the entry as it was when it was changed (`base`):

| What happens to the source | Unchanged in the chat | Changed in the chat |
|---|---|---|
| An entry is edited, or the card or lorebook updated, reset or imported again | follows it | the changed fields stay, the others follow it |
| An entry is deleted | gone | stays as the chat last had it, marked as only in this chat, until the user resets it |
| An entry is renamed | follows it | stays with it, and a removed one stays removed: chats know an entry by its id, not its name |
| The whole card or lorebook | cannot be deleted while a chat uses it | the same |
| The chat stops using the lorebook | not sent | not sent; the change is kept for when it is attached again |

**Which entry is which** (`lore.SameEntries`): the id of a card's entry is its first name, stored as `id` once the entry is renamed, so cards and files from before need nothing. Library entries have generated ids, which an export carries. When a card or lorebook is saved or replaced, an entry keeps the id of the stored one with the same `id`, else the same name, else, when the text is there once on both sides, the same text. A new entry never takes the id of one the lorebook has or just lost. One case remains: a file without ids whose entry has both a new name and a new text is a new entry; a changed old one then stays as only in this chat.

## Insertion foundation

- One insertion spec shared by lorebook entries, character sheet blocks, and author/starred entries: description, keywords/triggers, priority/order, surfaces/scope, transient/budget, recursion; per-variant defaults with hidden advanced overrides. Instruction sets are structural instructions, never insertion entries ([prompting-blocks.md](prompting-blocks.md)).
- Lore entries live in books owned by a home: `G1` chat, `G2` universe, `G4` user, `G5` character sheet (`G3` reserved). Chat resolution order: G1 the chat's own lorebook -> G2 active card embedded lore -> G4 user books, then G5 character sheet entries.
- Profile lore resolution (`space/prompt_resolve.go`): G2 comes from active card `data.lorebook` ordered position then key with sequential card ids and `Self` = card display name; G4 comes from the user books attached to the chat (`lorebook.refs` creation snapshot, in attachment order, sequential ordinal view ids) with literal `{{self}}`; missing attached books are skipped and malformed stored entries are skipped.
- Entry fields: description, keywords, trigger methods/scope, turn type (user|universe|any), probability, probability gate, sticky, cooldown, cadence, match depth/token window, recursion settings, transient flag, ignore-budget flag, priority, enabled, surfaces, relevance.
- Field defaults: `description` required; `priority=1000`, `match_turns=4`, `match_token_window=2000`, `turn_type=any` (the AI's messages count too), `transient=false`, `ignore_budget=false`, `probability_gate=false`, `word_order=any_order`, `relevance=false`, `sticky=0`, `cooldown=0`; probability `0..100`; invalid values rejected at write.
- Trigger `scope` selects where to scan/look (chat rows, active instructions, rendered party, joined lore), limited to the last `match_turns` messages, or further back until `match_token_window` tokens are read; `surfaces` selects which prompt surfaces the entry may be placed in. They are independent; per-surface evaluation and budgets never share pending state.
- An entry of an attached book that repeats an entry of the card's lorebook (same key and content) is left out, so a copy of that lorebook is not sent twice. A character that came with the universe has lore only through its library sheet, once per sheet.
- `toggles.lorebook` leaves out the chat's own (`chat`) and the G2 lorebook (`universe`) when the chat switched them off, `toggles.lore_entries` single G2 and G4 entries ([chat.md](chat.md)). G5 covers every attached party member, muted or not ([party.md](party.md)).
- Malformed stored entries are skipped, never break prompt assembly. Universe/character-authored text expands `{{self}}`; chat/user books leave it literal.

### Variant defaults

| Variant | Defaults | Notes |
|---|---|---|
| Character `description` | enabled, every turn, chat + active party | G5 block synthesized into the same lore pipeline; its entry also carries `appearance` and `personality` |
| Character `notes` ("Reminders" in the interface) | transient, fuzzy `{{self}}`, chat-only | G5 block; advanced overrides available |
| Character extra entries | same lore pipeline | G5 advanced defaults per entry |
| Character `appearance`/`personality` | part of the `description` entry (`CharacterSheet.LoreText`), under its triggers, switch and edits, also when the description itself is empty | Sent again when the AI writes the character (party call, universe reaction to it), and `appearance` in picture prompts, also while the description is off. The repeat is on purpose: close to the end it reinforces who the character is, in short and long contexts alike, always with the current text. The longer description is never repeated ([decision](../../docs/DESIGN.md)). `CharacterSheet.ScopedTexts` holds the scopes, without a user setting |
| Character `example` | party calls only | Never lore; profile `prompting.party.example` owns party example (`party_example` dropped) |
| Starred entries | entries of any lorebook the chat uses (no fixed cap; no second content store) | Add note makes a transient, ignore-budget, every-turn G1 entry placed in the tail (edits never affect the prefix cache); it becomes normal lore by changing those settings; a star whose entry is gone resolves `missing` (remove-only) |

## Trigger evaluation

- `enabled:false` never evaluates (absolute).
- Methods combine with OR, evaluated in order: cadence -> keyword -> probability; first satisfied wins. Relevance comes after all of them (below). Entries with neither keywords nor relevance never read the chat.
- **Keywords** are a list, and any one item is enough. An item found as written (any case) always matches. `word_order` says how else an item of several words may: `any_order` (default) needs all its words anywhere in the searched text, `in_order` needs them in that order with others allowed between, `phrase` nothing else. The first two leave out stop words such as "the". `fuzzy` accepts close spellings of each word (of 5 letters or more) and never changes the order. A recursion pass takes only the phrase, because it reads all entries that joined at once and loose words are found in that much text by accident.
- No configured method (no turn count, no keywords, probability unset) means always-on. An explicit `probability:0` disables that method without falling back to always-on.
- Cadence fires on the configured interval using the zero-based main-response index (greeting = 0).
- Probability rolls at most once per pull, never during recursion, and a pull that turns from an append into a rebuild keeps its rolls; a hit makes the entry transient. Transient entries always stay transient and roll probability first (a failed roll falls through to keywords).
- `probability_gate: true` (needs `probability`) turns probability into a filter: the entry rolls once at the start of the pull, a failed roll keeps it out of the whole pull, and a passed roll leaves cadence/keywords (recursion included) to decide. With no other method the gate alone decides.
- **Stay and cooldown** are for entries that come and go: `transient` ones and those with a chance above 0. `sticky: N` keeps an entry for the N turns after the one it fired on, triggered or not; triggering meanwhile does not extend it. `cooldown: N` is a blocker: for the N turns after that, nothing fires the entry. Then only text written after those turns can; what it fired on and what was written meanwhile is used up, also inside `match_turns`. No chance is rolled on either kind of turn. Text that does not belong to a turn (instructions, the rendered party) is never used up.
- On ordinary lore both are kept in the spec and ignored: it stays in the prompt once sent, so there is nothing to keep or to hold back, and a cooldown could only drop it at a rebuild. This is why a cooldown was removed on 2026-11-23 (`match_cooldown`); it returned on 2026-12-24 by making any entry transient, which surprised. Do not bring back either.
- A turn is one universe main response, the greeting included; its reactions to the party belong to that turn. In a free-form party, where it writes no main responses, every turn of the world counts. Firing counts from the turn it happened on, so a regenerate starts from the same state; chances are rolled again then. An entry dropped by the budget has not fired, and previews never count. An entry in cooldown has not triggered, so `ignore_budget` does not force it in.
- Gated entries, and entries with a chance that stay or cool down, are always transient, whatever `transient` says, so none can change the cached prefix. The editor says so.
- This state is transient: the scroll engine keeps the turns an entry fired on per entry, chat, and surface in memory. It survives rebuilds and connection changes, forgets those on deleted turns, and starts empty in a branch or copied chat and after a restart. It follows the stored entry, so adding or moving other entries keeps it.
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
- Static/baked entries render once at rebuild (grouped references section, order group -> priority -> read order, so entry 10 follows entry 9; the transient block orders priority -> group -> read order, then starred entries in the order of the Starred section); living entries append or update on later turns, each placed after the last history turn at the pull that triggered it and kept there until the next rebuild (if that turn is deleted, the append moves to the end of the history once); transient entries render in the transient section every pull (order priority -> tag) and re-evaluate/reroll on regeneration.
- Tags (`[G#,R#]`) identify entries; baked/appended entries never repeat in transient. Rendering and trigger matching both use the description.
- **Compression:** lore is instructions and reference text, so nothing compresses it on its own and an entry holds one text. To shorten an entry, `POST /compression/preview` returns the server engine's compression of a text and stores nothing; the editor shows it for correction and saves it through the ordinary entry update. There is no version history to restore the longer text from.
- Surfaces: each entry declares which prompt surfaces it participates in; evaluation and budget state are per surface.

## Budgets and selection

- **Lore ceiling (soft pool):** `LORE_BUDGET = min(lore_tokens, lore_percent * MCW / 100)`; a `0` side is ignored, both `0` = uncapped. The default is 15% of MCW, on purpose not of what the instructions leave free ([decision](../../docs/DESIGN.md)). It is a trimming allocation, never subtracted directly from MCW.
- **Actual usage:** `LB` = actual tokens (macros and `{{= }}` filled in) of regular entries after trimming plus every `ignore_budget` entry. Scroll uses actual `LB` for `AT = MCW - INSTRUCT - CT - MRT - LB`; underuse is not charged.
- `ignore_budget` ("force into context") entries are hard inserts in baked, transient, and append selection (never trimmed); they are exempt from `LORE_BUDGET`, the append cap, and lore trimming, may push usage over the lore ceiling, and count in actual `LB`; they are never silently dropped and remain bounded by MCW (tight-context/rebuild/hard-error regimes).
- **Choice, then order:** `ignore_budget` entries that trigger always go in, on top of `LORE_BUDGET`. Regular entries then fill the budget by priority (lower number first, then read order; entries found by relevance after all others, by rank), across all books and with always-on and triggered entries competing equally; an entry that does not fit is skipped and a smaller one after it may still go in. Checking for space stops when the budget is used up. Triggers are still evaluated for every entry, because an entry that ends up without space can trigger others and because probability rolls once per pull. The chosen entries are placed in the order of [their block](#placement-and-rendering). No part of the budget is held back for lore that triggers later: when the build filled it, such lore waits, and the next rebuild chooses by priority again among the lore that triggers then.
- **Passed over at a build:** a regular entry the build had no room for waits for the next build, so the append room stays free for lore that newly triggers. An entry that is new, edited or switched on since the build may still append (starring one is no edit), and so may one that stopped triggering and triggers again.
- **Forced lore mid-chat:** an `ignore_budget` entry that triggers between builds always joins that same message. The append cap does not apply to it and it takes none of the append room of regular lore. When the free room in the context is too small, the prompt is rebuilt once with the entry in it; while it keeps triggering it stays there without further rebuilds.
- **Regular soft split:** baked soft share = `LORE_BUDGET * (100 - lore_transient_percent) / 100`; baked fills up to its share first; transient then takes what remains (`LORE_BUDGET - baked - appends`, may exceed its soft share); any leftover goes back to baked. Soft split is trim order, not hard per-placement caps.
- **Shared pool (trim mode):** regular baked + regular transient + living appends <= `LORE_BUDGET`; each side caps against what the others already hold, transient yields to appends when tight.
- **Living appends:** separate always-finite append budget; default cap is 15% of `LORE_BUDGET` (2.25% of MCW at the default 15% ceiling); with an uncapped ceiling the append percent applies to MCW. Append cap = `min(configured append sides, LORE_BUDGET - regular baked - regular appends)`: transient lore is chosen after the appends and takes what they leave; `ignore_budget` entries are excluded from cap accounting and always included. Triggered lore between rebuilds heads to appends, not history capacity; normal operation leaves enough append reserve for several turns of living appends between rebuilds (tight-context regime warns and rebuilds each turn per [prompting-scroll.md](prompting-scroll.md)).
- **Sent once:** an entry whose text is in the baked block or was appended is not sent again, whatever triggers it, until the next build. Entries are matched by their stored identity, not by their text: two separate entries with the same text are both sent. Only a changed text adds something: one `(Updated)` copy with the next message, however many edits came before it. Copies already sent stay where they are, because taking one out changes everything after it and loses the cache from there; a later edit, or going back to an older text, adds a copy marked `(Updated 2, replaces all earlier versions)` and so on. Only a copy that no turn has followed yet (an edit before a swipe) is replaced. A build keeps only the newest text. Changing settings such as priority or keywords adds nothing.
- Over-cap appends within MCW are deferred per pull (skipped that turn, may trigger later); `(Updated)` entries always append so edits are immediately visible. An append that would push the prompt over MCW triggers a rebuild instead of overage.
- Transient references are lore (`LB`), re-rendered every pull bounded by remaining global lore budget; transient growth and deferred appends shrink history at the next compose/rebuild. Transient or lorebook entries that cannot be trimmed and would force MCW overage trigger a rebuild; never silently exceed MCW.
- `allow_lore_overage` keeps regular entries above the allocation: excess is actual `LB` and shrinks `AT`; it relaxes the lore pool, never MCW, and with overage only configured append sides limit appends.
- MCW trim order: non-`ignore_budget` regular lore trimmed first, then recent rounds down to half of `recent_rounds` (rounded down); if mandatory content (instructions + `CT` + `ignore_budget` lore + that half of the recent rounds) still exceeds MCW, hard error naming the components. `AT = 0` is a warning, not an error.
- Deleting baked entries or replacing a book forces rebuild; a baked edit to transient or surface-excluded text forces rebuild; ordinary lore edits append/update without a full rebuild.

## Ownership

| Concern | Owner | Rule |
|---|---|---|
| Entry storage, homes, resolution | lorebook manager + character/chat managers | books/entries and the lorebook of each chat; sheet/starred rows resolved through one lore pipeline |
| Trigger evaluation, selection, placement, budgets | prompting | read-only per pull |
| Token accounting | scroll | ceiling derived from scroll budget |
| Import/export/copy | lorebook manager + library | bundle/shared formats; chat-to-user copy |

## Invariants

- One insertion spec and per-variant defaults; character description/notes/extra entries and starred entries never fork insertion logic.
- Explicit `enabled:false` never fires; OR semantics never become AND; a missing method never becomes always-on.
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
