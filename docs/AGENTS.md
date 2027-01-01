# Documentation standards
*Purpose:* Documentation exists to accelerate LLM discovery of the current codebase, never to bloat context. Treat future LLM retrieval as the primary goal of every doc edit; omit anything easily inferred from code.

## Where things go
- **Designs** (`.chronicles_code/designs/`): what an area is for, who owns each concern, what is guaranteed, how it fails. One file for each area, a part for each aspect; list the code it covers on its `refs:` line. Start at `ddecr_map.md`.
- **Contracts** (`.chronicles_code/contracts/`): what two modules agree on where they meet.
- **Plans** (`.chronicles_code/plans/`): open work and the backlog. Longer topic notes stay in `docs/plans/`.
- **Documents**: guides for people (`server/docs/card-*.md`, `companion/docs/`, `docs/own-ui.md`), commands and env in the owning folder's `AGENTS.md`, procedures in `scripts/`, scratch in gitignored paths.
- **Folder `AGENTS.md` (<=25 lines):** what lives there, folder-only rules and commands, links to designs; never repeat root rules.
- **Single owner:** one owner for each fact (link, never duplicate); tag unverified claims `unverified` with exact files and symbols.
- **No history:** no past-tense narration, status announcements, test or route counts, old-design framing or step-by-step walkthroughs.

## Form
- 7-bit ASCII (`->`, `--`, `-`, straight quotes); dense fragments (`MUST`, `NEVER`, `A -> B -> C`); no filler; unwrapped sentences.
- Tables for ownership and contracts; one-line bullets naming exact files and symbols for invariants and failure modes.
- A new part is a heading with its id behind it: `### Title <!-- id: ddecr_chat.60 -->`. Never reuse or renumber an id.
- Refactor in place; never append by default; keep all constraints and edge cases.

## Allowed present aspects
- Hard contracts, non-obvious design choices, load-bearing quirks, common failure traps, and 1-3 line conceptual framing for abstruse code and write/read ownership.
