# Plans
- **Index (PLAN.md):** Keep entries to a strict 1-2 line summary per plan with links to topic files; link [backlog.md](backlog.md) as the single owner of open issues/unscheduled backlog (no duplicated item lists).
- **Topic Plans (docs/plans/<topic>.md):** Track roadmap, phase status, open decisions, and living next-entry state. Keep overviews high-level; never replace dedicated design pages.
- **Phase Specs (docs/plans/<topic>-<phase>.md):** Extract deep implementation specs, sequences, contracts, and rationale into referenced phase files. Do not compress these files.
- **Living State Only:** Update status in place. Never append dated session logs, timestamps, or narrative history (use docs/changelog/ for history). Keep only open/current/pending state; never maintain dropped/retracted registers or infer rejection from omission.
- **Deferred means approved:** a deferred or backlog item needs no further go-ahead; schedule it by technical order. Only an item explicitly marked as waiting on the user holds for them.
