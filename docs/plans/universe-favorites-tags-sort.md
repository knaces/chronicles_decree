# Universe favorites, tag filtering, and sorts (D-165) - issue capture

Status: RECORDED ONLY. Exploration pending; no design locked, no phase authorized.

## Reported issue (2026-12-08)

- Add a favorite/star system for universes: favorites act as a special tag and are kept on top/highlighted.
- Add tagging with selective enable/management of which tags are accepted as filters, defaulting to show all.
- Add sort by created name A-Z and Z-A, plus created-date sort.

## Current state (docs-verified, code unverified)

- No universe-level favorites, user tag-filter set, or name/date sort is documented anywhere.
- Adjacent, distinct systems that must not be confused or merged by accident:
  - chat-scoped lorebook favorites (`docs/subsystems/chat.md:56,68`);
  - connection default/"star" preselection (`docs/plans/connections.md:58,81-89`);
  - entity image tags and bulk tag presets (`docs/plans/images.md:7`, `D-088`);
  - party member sort (`docs/generated/defaults.md:79`).
- Universe list filtering/sorting behaviour is not described in a plan doc; verify against the list API before authorizing.

## Open questions (all unverified)

- Is "favorite" a reserved tag row, a boolean column, or a separate join table? Report says "special tag", which implies tag storage with reserved semantics.
- Does the favorite pin survive an active sort selection, and how are favorites ordered among themselves?
- Multi-user: favorites per user (profile-scoped) or global entity state? A shared single-user deployment makes this cheap now and expensive later.
- Where does the "enabled filter tags" set persist: system settings, profile, or a per-session UI pref? Report says selective management with default show-all, so it needs a durable owner.
- Which entities get favorites: universes only, or characters and lorebooks too? Report says universes; note the cheaper-to-generalize option without committing.
- Sort semantics: is "created name" a typo for name plus created date, are both directions needed for date, and is sorting server-side (pagination-stable) or client-side?
- Interaction with existing universe list filters, paging, and the landing new-chat picker (`D-164, which should reuse this).

## Constraints (captured, not authorized)

- There is no meaningful performance work in this scope; favorites and tag filters operate on the existing entity store.

## Acceptance sketch (draft)

- Star a universe from the list and the editor; starred universes pin to the top and are visibly marked.
- Filter panel lets the operator enable/disable which tags are offered as filters; default is all tags.
- Sort control offers name A-Z, name Z-A, and created date.
- Starred pinning coexists with an explicit non-favorite sort without hiding items.

## Next step (exploration brief)

- Universe entity schema and list endpoint (filter/sort params, paging), tag storage for universes, existing tag UI components on the universe page.
- How connection/default-star and lore favorites are modelled, to pick one consistent pattern.
- Profile/system settings ownership for a durable per-user filter set.
