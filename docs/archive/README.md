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
  a patch note to `ARCHITECTURE.md`, `docs/subsystems/*`, or `docs/README.md`.
- Superseded decisions, old patch notes, and retired designs go to
  `legacy-patches.md` (created when the first retired design lands; until then
  they stay in git history).
- Landed plans move to `plans/` here once their invariants have been extracted
  into a subsystem page.
- Audits move to `audits/` here once their findings are promoted to
  `docs/deferred.md` or closed.
- Prefer deletion over a "legacy" page: git history keeps it.

## Contents

| Path | What it is |
|---|---|
| [audits/](audits/) | Retired source audits (2026-11-22, 2026-11-23, 2026-11-23b). Evidence only; open work lives in `docs/deferred.md` and the plans. |
| [deferred-resolved.md](deferred-resolved.md) | Closed `D-###` rows moved out of `docs/deferred.md` (2026-11-25) |
| [logs/2026-11-foundation.md](logs/2026-11-foundation.md) | History entries for 2026-11-21 and earlier |
| [foundation-consolidation.md](foundation-consolidation.md) | Closed execution record, Phases 18-21 |
| [priority-audit.md](priority-audit.md) | 2026-11-17 audit |
| [wave-1.md](wave-1.md) | Closed Wave 1 execution record |
| [scroll-context-profiles.md](scroll-context-profiles.md) | Allocator superseded by `docs/plans/scroll-budget.md` |

Planned moves (not done yet; each needs its inbound links rewritten first):

- `docs/plans/foundation-replan.md`, `foundation-hardening.md`, `refactors.md`
  → `plans/`
- `docs/source-audit-2026-11-24.md` → `audits/` once D-145/D-154 and the
  `CO-*` items close
