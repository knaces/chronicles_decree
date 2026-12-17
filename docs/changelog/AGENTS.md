## Changelog
- **Exclusive Location:** Document present and past-tense state changes ONLY in the changelog; keep all other docs strictly declarative.
- **Daily Index (docs/changelog/YYYY-MM-DD.md):** Append terse, high-level bullet points of changes.
- **Ephemeral Deep Dives (docs/changelog/YYYY-MM-DD-<reference>.md):** Offload dated discoveries, root-cause context, and complex rationale here, linked from the daily index. NEVER rehash commit diffs or git history.
- **Rotation:** `scripts/rotate-changelogs.ps1` (mirrored `.sh`) treats all `YYYY-MM-DD*.md` files for one date as one group (daily index + deep dives move together), keeps the newest 5 date groups in `docs/changelog/`, moves older groups to `docs/archive/changelog/`, and leaves non-dated files (e.g. `AGENTS.md`) in place.
- **Non-Permanent Boundary:** Treat changelog files as ephemeral point-in-time context, NOT permanent specs. Always record unresolved issues, risks, or gaps in the owning plan (docs/plans/<topic>.md) or design doc so they stay visible for future work.
