# Documentation standards
*Purpose:* Documentation exists to accelerate LLM discovery of the current codebase, never to bloat context. Treat future LLM retrieval as the primary goal of every doc edit; omit anything easily inferred from code.

## Scope & Line Budgets
- **Design page skeleton:** Purpose / Core concepts / Ownership / Flow and interfaces / Invariants / Failure modes / Future hooks / Dropped legacy (omit empty sections). Target <= 90 lines; split by aspect, not by file.
- **Single owner:** Keep one owner per fact (link instead of duplicating); tag unverified claims `unverified` with exact files/symbols to inspect.
- **Ask-or-drop rule:** Document ONLY listed aspects at their matching scope (`Overall Architecture`, `Subsystem`, or `Local Code`). Move, ask before adding anything outside scope, or drop.
- **`docs/ARCHITECTURE.md` (<=80 lines):** System topology, cross-module flows/links, global writer/reader ownership, and 1-3 line design framing.
- **Cross-cutting routing:** Commands/env -> owning folder `AGENTS.md`; invariants -> `ARCHITECTURE.md` or owning project design page (`server/docs`, `ui/<project>/docs`, `companion/docs`); procedures -> `scripts/`; scratch -> gitignored paths.
- **Subsystem / aspect pages (<=80 lines):** Owned by the project, no root `docs/subsystems/` folder: server aspects in `server/docs/<aspect>.md` (index `server/docs/index.md`), UI project contracts in `ui/<project>/docs/*.md`, companion pages in `companion/docs/*.md`; root `docs/` holds cross-cutting pages only. Fixed skeleton where it applies: `Status` (`current|unverified`), `Scope`, `Owners`, optional 1-3 line framing, `Precedence`, `Ownership` table, `Invariants`, `Interface`, `Failure modes`; split by aspect on overflow after pruning.
- **Folder `AGENTS.md` (<= 25 lines):** What lives in the folder, rules/commands that apply only there, links to its design pages. Loaded when working in that folder; never repeat root rules; link to this file for shared standards. May include high-risk directory tripwires.
- **Keep Files Concise:** Maximize information density to prevent instruction drift.
  - **Brevity:** Avoid verbose wording; expand only to resolve real ambiguities.
  - **No Redundancy:** Reference existing docs or codebase paths rather than restating easily discoverable facts.
  - **Targeted Specs:** Limit design details to high-invariant systems (prompting, chat/turn flow, jobs/streaming, sync, config, auth).
  - **Standard Patterns:** Assign standard entity CRUD an owner and point to the standard validation/CRUD contract--never re-specify boilerplate CRUD.
- **No history in present docs:** no past-tense narration, phase/status announcements, "Pass 1/Pass 2" labels, test or route counts, changelog references, old-design/oracle framing, or step-by-step walkthroughs.

## Formatting & Pruning (Exempt: `docs/plans/<topic>.md` and `docs/plans/<topic>-<phase>.md`)
- **Syntax:** 7-bit ASCII (`->`, `--`, `-`, straight quotes `" '`). Imperative/fragment syntax (`MUST`, `NEVER`, `A -> B -> C`); ban filler ("In order to...", "This handles...", "Note that..."). Unwrapped paragraphs or one sentence per line (never hard-wrap at 80/100 chars).
- **Structure:** Markdown tables for ownership/contracts/code maps; 1-line grep-anchored bullets (~20 words max, 1 fact per bullet, naming exact files/tables/symbols) for invariants, precedence, and failure modes.
- **Refactor in place:** NEVER default to appending. Inspect surrounding lines and merge/rewrite in place while preserving all constraints and edge cases.
- **BANNED in present docs:** Prose paragraphs, past-tense history, status/phase narration, test/route counts, code/schema duplication, old-design comparisons, and step-by-step walkthroughs.

## Allowed Present Aspects when applicable
- **Hard contracts:** Guarantees, boundaries, cross-module links.
- **Non-obvious design choices:** Constraints and trade-offs not obvious from code.
- **Load-bearing quirks:** Subtle behaviors/workarounds that break if altered.
- **Common failure traps:** Pitfalls when changing contracts/quirks and stale doc lines found during inspection.
- **Conceptual framing (1-3 lines max):** High-level mental model ONLY for abstruse code and write/read ownership.
