# Documentation Standards

## Scope & Line Budgets
- **Ask-or-drop rule:** Document ONLY listed aspects at their matching scope (`Overall Architecture`, `Subsystem`, or `Local Code`). Drop, move, or ask before adding anything else.
- **Single owner:** Keep one owner per fact (link instead of duplicating); tag unverified claims `unverified` with exact files/symbols to inspect.
- **`docs/ARCHITECTURE.md` (<=80 lines):** System topology, cross-module flows/links, global writer/reader ownership, and 1-3 line design framing.
- **`docs/subsystems/<subsystem>.md` (<=80 lines):** Fixed skeleton: `Status` (`current|unverified`), `Scope`, `Owners`, optional 1-3 line framing, `Precedence`, `Ownership` table, `Invariants`, `Interface`, `Failure modes`. Split to `docs/subsystems/<subsystem>-<part>.md` on overflow after pruning.
- **`<base_src>/<subsystem>/AGENTS.md` (<=20 lines):** High-risk directory tripwires using allowed aspects.
- **Cross-cutting routing:** Commands/env -> root `AGENTS.md`; invariants -> `ARCHITECTURE.md` or owning subsystem doc; procedures -> `scripts/`; scratch -> gitignored paths.

## Formatting & Pruning (Exempt: `docs/plans/<topic>.md`)
- **Plan exemption:** Do NOT compress `docs/plans/<topic>.md`; preserve full design specs, sequences, contracts, and rationale.
- **Syntax:** 7-bit ASCII (`->`, `--`, `-`, straight quotes `" '`). Imperative/fragment syntax (`MUST`, `NEVER`, `A -> B -> C`); ban filler ("In order to...", "This handles...", "Note that..."). Unwrapped paragraphs or one sentence per line (never hard-wrap at 80/100 chars).
- **Structure:** Markdown tables for ownership/contracts/code maps; 1-line grep-anchored bullets (~20 words max, 1 fact per bullet, naming exact files/tables/symbols) for invariants, precedence, and failure modes.
- **Refactor in place:** NEVER default to appending. Inspect surrounding lines and merge/rewrite in place while preserving all constraints and edge cases.
- **BANNED in present docs:** Prose paragraphs, past-tense history, test counts, code/schema duplication, and step-by-step walkthroughs.

## Allowed Present Aspects
- **Hard contracts:** Guarantees, boundaries, cross-module links.
- **Non-obvious design choices:** Constraints and trade-offs not obvious from code.
- **Load-bearing quirks:** Subtle behaviors/workarounds that break if altered.
- **Common failure traps:** Pitfalls when changing contracts/quirks and stale doc lines found during inspection.
- **Conceptual framing (1-3 lines max):** High-level mental model ONLY for abstruse code and write/read ownership.
