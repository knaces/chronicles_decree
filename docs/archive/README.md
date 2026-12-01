# Archive

Historical material. **Nothing here is current behavior.**

## Read policy

Never read or search this folder unless the user explicitly asks for it, or a
task explicitly needs historical evidence (a regression investigation, a "why
was this designed this way" question, or a superseded-design comparison). Do not
use it to resolve a question about current behavior: if the current answer is
missing, fix the owning page under `../subsystems/` or
[../../ARCHITECTURE.md](../../ARCHITECTURE.md).

`docs/archive/` and `docs/changelog/` are excluded from search via `.rgignore`.

## Write policy

- A current page is replaced in place. Never append an "update ..." section or a
  patch note to `../ARCHITECTURE.md` or `../subsystems/*`.
- Landed plans move to `plans/` once their invariants are extracted into a
  subsystem page. Add the archive banner, freeze the status header, and collapse
  stale `Remaining`/open checklists so an old list cannot be read as pending work.
- Daily checkpoints go to `../changelog/YYYY-MM-DD.md`, not here. The rotation
  keeps the newest 5 there; older entries move to `changelog/` here.
- Prefer deletion over a "legacy" page: git history keeps it.
- Present docs never link into this folder (enforced by `docsgen` R7).

## Contents

[MANIFEST.md](MANIFEST.md) is the authoritative map of the 2026-11 rebuild:
every retired path -> archive path -> owning page. This README owns policy and
the archive index; `MANIFEST.md` owns the retired-path map, so the policy stays
short and the historical lookup stays complete.

| Path | What it is |
|---|---|
| [MANIFEST.md](MANIFEST.md) | Rebuild manifest: moved narratives, extractions, deleted stubs, retired plans |
| [legacy-2026-11/](legacy-2026-11/) | Frozen pre-rebuild snapshot (`narratives/`, `extractions/`) |
| [audits/](audits/) | Retired source audits (2026-11-22 .. 2026-11-24). Evidence only |
| [deferred-resolved.md](deferred-resolved.md) | Closed `D-###` rows retired from the former deferred list |
| [notes/](notes/) | Raw issue/spec notes whose open work moved to `../plans/` |
| [plans/](plans/) | Landed plan records, including `plans/2026-11-25.md` |
| [logs/](logs/) | Pre-rebuild history entries (superseded by `../changelog/`) |
| [foundation-consolidation.md](foundation-consolidation.md) | Closed execution record, Phases 18-21 |
| [priority-audit.md](priority-audit.md) | 2026-11-17 audit |
| [wave-1.md](wave-1.md) | Closed Wave 1 execution record |
| [scroll-context-profiles.md](scroll-context-profiles.md) | Allocator superseded by the scroll budget redesign |
