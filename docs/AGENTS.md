# Documentation standards
*Purpose:* Documentation exists to accelerate LLM discovery of the current codebase, never to bloat context. Treat future LLM retrieval as the primary goal of every doc edit; omit anything easily inferred from code.

## Scope & line budgets
- **Design pages (<=90 lines):** skeleton Purpose / Core concepts / Ownership / Flow and interfaces / Invariants / Failure modes / Future hooks / Dropped legacy (omit empty sections); split by aspect, not file; where applicable also Status (`current|unverified`), Scope, Owners, framing, Precedence, Ownership table, Invariants, Interface, Failure modes.
- **`docs/ARCHITECTURE.md` (<=80 lines):** system topology, cross-module flows/links, global writer/reader ownership, 1-3 line design framing.
- **Ownership & routing:** no root `docs/subsystems/`: server aspects in `server/docs/<aspect>.md` (index `server/docs/index.md`), UI contracts in `ui/<project>/docs/*.md`, companion pages in `companion/docs/*.md`, root `docs/` cross-cutting only. Commands/env -> owning folder `AGENTS.md`; invariants -> `ARCHITECTURE.md` or owning project design page; procedures -> `scripts/`; scratch -> gitignored paths.
- **Folder `AGENTS.md` (<=25 lines):** what lives there, folder-only rules/commands, links to design pages; never repeat root rules; link here for standards; may include directory tripwires.
- **Single owner:** keep one owner per fact (link, never duplicate); tag unverified claims `unverified` with exact files/symbols. Ask-or-drop: document only listed aspects at matching scope or drop.
- **Concise:** maximize density; no verbose wording; expand only for real ambiguities; reference paths instead of restating discoverable facts; limit deep specs to high-invariant systems (prompting, chat/turn, jobs/streaming, sync, config, auth); standard CRUD points to the standard validation/CRUD contract.
- **No history in present docs:** no past-tense narration, phase/status announcements, Pass 1/Pass 2 labels, test/route counts, changelog references, old-design/oracle framing, or step-by-step walkthroughs.

## Formatting & pruning (exempt: `docs/plans/<topic>.md` and `docs/plans/<topic>-<phase>.md`)
- 7-bit ASCII (`->`, `--`, `-`, straight quotes); imperative/fragment syntax (`MUST`, `NEVER`, `A -> B -> C`); ban filler ("In order to...", "This handles...", "Note that..."); unwrapped sentences (never hard-wrap at 80/100).
- Tables for ownership/contracts/code maps; 1-line grep-anchored bullets (~20 words, one fact, exact files/tables/symbols) for invariants, precedence, failure modes.
- Refactor in place; NEVER default to append; preserve all constraints and edge cases.
- Banned in present docs: prose paragraphs, past-tense history, status/phase narration, test/route counts, code/schema duplication, old-design comparisons, step-by-step walkthroughs.

## Allowed present aspects
- Hard contracts, non-obvious design choices, load-bearing quirks, common failure traps, and 1-3 line conceptual framing for abstruse code and write/read ownership.
