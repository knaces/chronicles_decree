# Plan — Instruction Grouping (paired delimiters)

> **Status:** archived 2026-11-27. Landed/superseded record: frozen history,
> not current behavior. Any `Remaining`, `Open questions`, `Gaps`, unchecked
> box, or deferred list below is closed or carried in [PLAN.md](../../plans/PLAN.md);
> never read it as pending work.

**Status:** Landed 2026-11-17. Frozen record; see the banner above.

**Implementation notes**

- `defaults.InstructGrouping` + `MergeInstructGrouping` (present key wins,
  explicit empty removes).
- `scroll.Manager.SetDefaults(user)` wired from `space`; effective grouping
  is defaults over `user.config.instruct_grouping`.
- `scroll/grouping.go` wraps contiguous runs; delimiters are
  `SourceGrouping` blocks (`Section` = the group's section,
  `Name` = instructions/scenario/core-references/dynamic-references).
  Dynamic references are wrapped every pull in `transientBlocks`.
- Settings → Profile gained the four header/footer pairs; save writes the
  full object to `user.config.instruct_grouping` (empty string = removed).
- Tests: `defaults` merge/shipped parse, `scroll` wrap-run/order/profile
  override, `state/grouping.test.ts`.

## Goal

Wrap the four core prompt groups in configurable paired delimiters so the
model sees explicit boundaries instead of one flat stream:

| Group | Blocks wrapped | Default delimiters |
|---|---|---|
| System instructions | card instruction sets + promptbook supplements | `<instructions>` … `</instructions>` |
| Scenario block | active scenario instruction | `<scenario>` … `</scenario>` |
| Core references | consolidated baked lorebook references | `<core_references>` … `</core_references>` |
| Dynamic references | transient/probability lorebook references | `<dynamic_references>` … `</dynamic_references>` |

The append scroll (living `[G#,R#]` appends plus chat history) and the
volatile tail are **not** wrapped: they are already ordered and tagged.

Each side is independently configurable, so a user can use XML, brackets,
headers without footers, or remove a pair entirely. Configuration is
**user level** (one profile setting), not per chat and not on universe
cards.

## Data

`defaults/defines/formatting.json` already ships `user.instruct_grouping`:

```json
"instruct_grouping": {
  "instruct_system_header": "<instructions>",
  "instruct_system_footer": "</instructions>",
  "instruct_scenario_header": "<scenario>",
  "instruct_scenario_footer": "</scenario>",
  "instruct_static_header": "<core_references>",
  "instruct_static_footer": "</core_references>",
  "instruct_volatile_header": "<dynamic_references>",
  "instruct_volatile_footer": "</dynamic_references>"
}
```

- **Server:** `defaults.InstructGrouping` (typed, 8 strings) on `User`,
  plus a sparse merge helper over `user.config.instruct_grouping`
  (present key wins, including an explicit empty string = removed).
- **UI:** Settings → Profile gets a *Prompt grouping* fieldset with four
  header/footer pairs, prefilled from `/defaults` and saved through
  `state/profile.ts`; the effective object is profile-over-defaults.
- Unknown keys in the stored object are ignored; missing keys inherit.

## Placement

Grouping is assembled in the Scroll, not in the UI, so every consumer
(`/context`, provider payload, debug preview) sees the same blocks:

- After the ordered contributors run, `scroll` wraps contiguous runs:
  - `card-instruction` + `user-supplement` → system pair
  - `scenario-instruction` → scenario pair
  - `lorebook-baked` → core-reference pair
  - `lorebook-transient` (rendered every pull) → dynamic pair
- Delimiters are ordinary payload blocks
  (`Section` = the group's section, `Source` = `grouping`,
  `Name` = group name, `Role: system`), so token accounting, the context
  inspector, and message merging work unchanged.
- A pair renders only when its group has content; header/footer may be
  used independently.
- Static groups stay inside the cached prefix: grouping must be stable
  until the profile changes. `PUT /user` already publishes
  `notify.KindProfile` and invalidates every open engine, which rebuilds
  the prefix.
- Empty/whitespace delimiter values disable that side (supports
  "headers only" and "no delimiters").

## Touchpoints

- `server/src/defaults/defaults.go` — struct + fallbacks + merge.
- `server/src/scroll/contributors.go` / `rebuild.go` / `lore.go` /
  `payload.go` — grouping application + `SourceGrouping`.
- `server/src/scroll/engine.go` — `SetDefaults` (manager) / grouping
  snapshot on the engine.
- `server/src/space/space.go` — wire defaults into the scroll manager.
- `webui/app/src/api/types.ts` — `InstructGrouping` on `Defaults.user`
  and `Config`.
- `webui/app/src/components/settings/settings-profile.ts` — editor.
- Docs: `AGENTS.md` (Scroll static order note), `docs/systems.md`, the day's
  `docs/archive/logs/` entry, and the `docs/archive/priority-audit.md`
  sequencing note.

## Tests

- Defaults: parse the shipped file, fallback when missing, sparse merge
  (present empty clears, absent inherits).
- Scroll: a golden test that the four groups are wrapped in order, that
  empty groups are not wrapped, and that one-sided delimiters render.
- Existing scroll block-order test stays green (no defaults wired →
  no delimiters).
- WebUI: pure merge helper for effective grouping.
