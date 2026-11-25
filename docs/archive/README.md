# Archive (Tier 3)

Historical material. **Nothing here is current behavior.**

## Read policy

Never read or search this folder unless the user explicitly asks for it, or a
task explicitly needs historical evidence (a regression investigation, a
"why was this designed this way" question, or a superseded-design comparison).
Do not use it to resolve a question about current behavior — if the current
answer is missing, fix the owning page under `../subsystems/` or
[../../ARCHITECTURE.md](../../ARCHITECTURE.md).

## Write policy

- A current page is **replaced in place**. Never append an "update …" section or
  a patch note to `ARCHITECTURE.md` or `docs/subsystems/*`.
- Superseded decisions, old patch notes, and retired designs go to
  `legacy-patches.md` (created when the first retired design lands; until then
  they stay in git history).
- Landed plans move to `plans/` here once their invariants have been extracted
  into a subsystem page. Do not keep a nested archive under `docs/plans/`.
- Before moving a landed plan, mark its status header `Landed <date>` and
  collapse stale `Remaining`/open checklists into delivered context so an old
  list cannot be read as pending work.
- Daily checkpoints are the only chronology: one compact
  `[YYYY-MM-DD] [IMPLEMENTED|PARTIAL|CANCELLED]` line per landed/cancelled/
  handed-off item in `logs/YYYY-MM-DD.md`. There is no active history file.
  If an LLM reference history is ever needed, cap it at the last 20 checkpoint
  entries, prune it at every checkpoint, and keep it outside active docs.
- Release history is separate: a root `CHANGELOG.md` based on released
  versions, added only when needed. Archive closed major-version sections under
  `notes/changelog/` when that file grows.
- Audits move to `audits/` here once their findings are promoted to
  `docs/plans/PLAN.md` or closed.
- Prefer deletion over a "legacy" page: git history keeps it.

## Contents

| Path | What it is |
|---|---|
| [audits/](audits/) | Retired source audits (2026-11-22, 2026-11-23, 2026-11-23b, 2026-11-24). Evidence only; open work lives in `docs/plans/PLAN.md` and the plans. |
| [deferred-resolved.md](deferred-resolved.md) | Closed `D-###` rows retired from the former deferred list; open rows now live in `docs/plans/PLAN.md` |
| [plans/2026-11-25.md](plans/2026-11-25.md) | Landed plan records moved out of the former nested `docs/plans/archive/` |
| [logs/2026-11-foundation.md](logs/2026-11-foundation.md) | History entries for 2026-11-21 and earlier |
| [logs/2026-11-25.md](logs/2026-11-25.md) | Daily checkpoint entries |
| [foundation-consolidation.md](foundation-consolidation.md) | Closed execution record, Phases 18-21 |
| [priority-audit.md](priority-audit.md) | 2026-11-17 audit |
| [wave-1.md](wave-1.md) | Closed Wave 1 execution record |
| [scroll-context-profiles.md](scroll-context-profiles.md) | Allocator superseded by `docs/plans/scroll-budget.md` |

Planned moves (not done yet; each needs its inbound links rewritten first):

- `docs/plans/foundation-replan.md`, `foundation-hardening.md`, `refactors.md`
  → `plans/`
