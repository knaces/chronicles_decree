# Documentation standards

- **One owner per fact:** link instead of duplicating. 7-bit ASCII (`->`, `--`, `"`), imperative fragments, one fact per bullet, tables for ownership/contracts.
- **Design page skeleton:** Purpose / Core concepts / Ownership / Flow and interfaces / Invariants / Failure modes / Future hooks / Dropped legacy (omit empty sections). Target <= 90 lines; split by aspect, not by file.
- **CRUD is not re-specified:** straightforward entity CRUD gets an owner and the standard validation/CRUD contract; design details are reserved for systems with real invariants (prompting, chat/turn flow, jobs/streaming, sync, config, auth).
- **Folder `AGENTS.md` (<= 25 lines):** what lives in the folder, rules/commands that apply only there, links to its design pages. Loaded when working in that folder; never repeat root rules.
- **Plans:** `plans/<topic>.md` carry roadmap, phase status, open decisions, and session handoffs; they never replace design pages. Never delete existing plan content.
- **No history in present docs:** no past-tense narration, no test counts, no changelog references, no step-by-step walkthroughs.
- **Never hand-edit generated docs:** regenerate with tooling.
