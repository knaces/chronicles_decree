# Landing page new-chat tagging and sorting (D-164) - issue capture

Status: RECORDED ONLY. Exploration pending; no design locked, no phase authorized. Bug-vs-never-implemented is unresolved.

## Reported issue (2026-12-08)

- The landing page "New Chat" flow appears broken: it only offers template selection.
- It should use the same tagging system as the universe page.
- It is missing the sorting options "most instruction" and "most scenario".

## Current state (docs-verified, code unverified)

- Landing route precedence is documented (`docs/subsystems/ui.md:22`).
- Starter universes are seeded from `app.starter.universes` (`docs/generated/defaults.md:41`).
- Connection preselection in the new-chat form is a separate, already-planned axis (`docs/plans/connections.md`, Phase 7) - not the same as universe tagging.
- No plan or subsystem doc describes new-chat universe selection by tag or those two sort orders.

## Open questions (all unverified)

- Is "template" here the same object as a universe `scenario`, or a separate starter concept? Report says template only.
- What exactly is "the same tagging system as the universe page": which component, store, and persistence backs it, and is it currently shared or forked per page?
- Where would "most instruction" / "most scenario" ordering come from: a stored counter, a count computed at browse time, or an existing index? Does the universe list API accept those sort keys today?
- Do universes, scenarios, greetings, characters, and lorebooks share one tag store, or does each entity carry its own?
- Is the current behaviour a regression (selection replaced by template-only) or never-built?
- Multi-user: is starter/template visibility per user?

## Constraints (captured, not authorized)

- Do not fork a second tag picker; the universe page one is the owner and must be extracted/reused.
- Landing selection must not change existing chat-creation API contracts without an explicit phase.

## Acceptance sketch (draft)

- New-chat universe selection exposes the same tag filter UI as the universe page, from one shared implementation.
- Sort control offers at least default, most instruction, most scenario, plus the name/date sorts from `D-165` if that lands first.
- Selecting a universe and a scenario composes correctly with connection preselection.

## Next step (exploration brief)

- Landing/new-chat page components and stores; the universe page tag filter component; the universe list API sort/filter parameters.
- Any existing counters or ordering fields for instruction/scenario counts; whether templates are a distinct entity.
