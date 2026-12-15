# Lore: entries, triggers, budgets, placement

**Purpose.** Inject relevant lorebook entries into a prompt by trigger evaluation, placement, and budgets, without breaking on imperfect stored data. Lore evaluation is deterministic per pull and surface-aware from the start.

## Entries and homes

- Lore entries live in books owned by a home: `G1` chat, `G2` universe, `G4` user, `G5` character sheet (`G3` reserved). Chat resolution order: G1 -> G2 -> G4, then character sheet entries.
- Entry fields: description/text, keywords, trigger methods/scope, turn type (user|universe|any), probability, cadence, match depth/token window, recursion settings, transient flag, ignore-budget flag, priority, enabled, surfaces, compressed render text.
- Trigger `scope` selects where to scan/look; `surfaces` (D-161, a first-class field from day one) selects which prompt surfaces the entry may be placed in. They are independent; per-surface evaluation and budgets never share pending state.
- Malformed stored entries are skipped, never break prompt assembly. Character sheets synthesize description/notes/extra entries into the same entry shape.
- **Starred lorebook entries (author-note equivalent):** chat-scoped quick notes built on ordinary lorebook entries; the simplified note view edits a transient, ignore-budget entry (no trigger method -> always-on) attached to the chat. They render through the normal transient lore path (tag rules and MCW bound apply), can be reconfigured/changed quickly, and are not a separate prompt block.

## Trigger evaluation

- `enabled:false` never evaluates (absolute).
- Methods combine with OR, evaluated in order: cadence -> keyword/score -> probability; first satisfied wins.
- No configured method (no turn count, no keywords, probability unset) means always-on. An explicit `probability:0` disables that method without falling back to always-on.
- Cadence fires on the configured interval using the zero-based main-response index (greeting = 0).
- Probability rolls at most once per pull, never during recursion; a hit makes the entry transient. Transient entries always stay transient and roll probability first (a failed roll falls through to keyword/score).
- Recursion: keyword-only passes scan text activated by prior passes; `recursion_only` entries require keywords and cannot combine probability/cadence; later passes never re-test chosen entries or score; max recursion is bounded by config.
- Scan scope is explicit: chat rows (bounded by match turns and token window, filtered by turn type/role), active instructions, rendered party, lore corpus. The lore corpus is supplied identically on rebuild and append.

## Placement and rendering

- Static/baked entries render once at rebuild (grouped references section, order group -> priority -> id); living entries append or update in scroll on later turns; transient entries render in the transient section every pull (order priority -> tag) and re-evaluate/reroll on regeneration.
- Tags (`[G#,R#]`) identify entries; baked/appended entries never repeat in transient. Rendering uses effective text (compressed when present); trigger matching always uses the original description.
- Surfaces: each entry declares which prompt surfaces it participates in (D-161); evaluation and budget state are per surface.

## Budgets and selection

- Lore ceiling = smaller of the configured lore token cap and lore percent of MCW (both zero = uncapped). `ignore_budget` inserts first in baked/transient/appended and is exempt from the lore ceiling but never from MCW.
- Baked entries receive the baked share (100 - transient percent) of the ceiling as a soft share; transient receives the remainder; leftover can return to baked. Over-cap living appends are deferred per pull and may trigger later; `(Updated)` entries always append even over cap.
- Deleting/compressing baked entries or replacing a book forces rebuild; ordinary lore edits append/update without a full rebuild.

## Ownership

| Concern | Owner | Rule |
|---|---|---|
| Entry storage, homes, resolution | lorebook manager | books/entries; chat book lifecycle |
| Trigger evaluation, selection, placement, budgets | prompting | read-only per pull |
| Token accounting | scroll | ceiling derived from scroll budget |
| Import/export/copy | lorebook manager + library | bundle/shared formats; chat-to-user copy (D-121) |

## Invariants

- Explicit `enabled:false` never fires; OR semantics never become AND; a missing method never becomes always-on.
- Probability rolls at most once per pull and never in recursion; transient rerolls per pull.
- Tags are deduped across baked/appended/transient; trigger matching uses original text; rendering uses effective text.
- Malformed entries skipped; lore never forces a rebuild except baked/compression/book-replacement changes; lore never writes chat rows.
- Rebuild and append evaluate the same corpus and agree.

## Failure modes

- Over budget -> deferred living append or skip; ignore-budget still bounded by MCW.
- Corpus mismatch -> one corpus both paths; empty corpus is legal.
- Stale baked text after edit -> update event appends or rebuilds per rule.
- Invalid recursion config -> rejected at validation or skipped at runtime.

## Future hooks

- **D-161 lore surface scoping:** `surfaces` on entries from day one; filter matches per surface before selection; per-surface budgets and baked/prefix hashes; cadence, turn counts, recursion, transient rerolls per surface; `ignore_budget` per surface; no shared pending state across surfaces.
- **D-124 transient cooldown:** last-trigger turn per entry/chat/surface with a suppression window; state behavior across rebuild, branch, and copy defined with the lore manager; starred quick notes remain explicit always-on notes (not subject to cooldown unless configured).
- **D-121:** copy chat book to user (G1 -> G4 remap, id and attachment rules) and export; **D-119/D-031:** corpus source, top-N/threshold score semantics, vector index owner, websearch tool seam; **D-111:** prompt exposure of `/db ext` as an opt-in contributor, not a lore entry; **D-112:** view transform never changes lore evaluation.

## Dropped legacy

- Empty-corpus/append corpus mismatch; inert vector/score config; unused placement enum; flat matcher fallback; shared cross-surface pending state.
