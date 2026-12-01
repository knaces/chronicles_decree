# Plan — Prompt macros

> **Status:** archived 2026-11-27. Landed/superseded record: frozen history,
> not current behavior. Any `Remaining`, `Open questions`, `Gaps`, unchecked
> box, or deferred list below is closed or carried in [PLAN.md](../../plans/PLAN.md);
> never read it as pending work.

**Status:** Landed 2026-11-17. Frozen record; see the banner above.

## Placeholders

| Macro | Scope | Expansion |
|---|---|---|
| `{{user}}` | all prompt text (existing) | The chat's user-row persona display name when selected, else the profile display name (default `User`), expanded before request-side regex. Response-side regex never sees macros. |
| `{{universe}}` | prompts with an active chat (added with rank 34) | The active universe card display name (creation prefix stripped); literal when no card is resolved. |
| `{{party}}` | party instructions only (existing) | Context-aware: the reacting member's name for individual calls, or a comma-separated list for grouped calls. |
| `{{allparty}}` | prompts with roster context (new) | Every roster name, **including the user row**, regardless of enabled/active/present/offstage state. |
| `{{allnotuser}}` | prompts with roster context (new) | Every roster name **except the user row**, regardless of enabled/active/present/offstage state. |
| `{{self}}` | universe/character-authored text (added with rank 34) | The owning entity's display name — universe card or character sheet. Resolved at block creation (instructions, scenario, lorebook, character G5, party sheet, entity Imagine); promptbook and chat leave it literal. |

### Rules

- Names use `identity.DisplayName` (the date-code prefix is stripped) and keep
  roster id order (0 first, then ascending ids).
- The user row (id 0) expands to its persona character's display name when set,
  otherwise the profile name.
- "Active or not" is literal: disabled members, offstage members, and members
  with no connection still appear. This makes the macros stable for rosters
  used in instructions and for the model's overall cast awareness.
- `{{party}}` stays scoped to party instruction text (individual/grouped
  reaction calls) where "who is speaking" is meaningful. It is never expanded
  in the main scene prompt.
- `{{allparty}}`/`{{allnotuser}}` expand wherever the prompt pipeline has the
  roster loaded (main scene reply, party reactions, universe reactions). In a
  context without a roster they remain literal so a typo is visible.
- Unknown tokens are left untouched; no error.
- Expansion order: `{{user}}` → party macros → request-side regex. Response-side
  regex never sees macros (they are prompt-only).
- Command-level id macros are separate from the name macros above:
  `{{selfid}}`/`{{targetid}}` expand only in `/db` / `/lastreply` command text
  (owner/target ids; `0` = user, a party id, `universe`, or `party` for a
  group). `find`, `replace`, and generated text never expand them.

## Implementation shape

- `server/src/macros`: `ExpandAll(text, user, roster, hasUser)` handles `{{user}}`
  then `{{allparty}}`/`{{allnotuser}}` in one pass, `ExpandUniverse` handles
  `{{universe}}`, and `ExpandSelf` handles `{{self}}` where the text is authored;
  `prompt.Messages` applies `ExpandAll` + `ExpandUniverse`. `hasUser` marks
  roster[0] as the id-0 user row, so `{{allnotuser}}` excludes positionally and a
  deleted user row never drops the first NPC.
- `{{self}}` call sites: `scroll/contributors.go` (card instructions, scenario
  instruction, post instructions), `scroll/characters.go` (universe lorebook
  entries + character G5 entries), `character/render.go` (party sheet), and
  `chat/entity_image.go` (entity Imagine prompts). Each passes the owning
  entity's `identity.DisplayName`.
- `chat/prompt.Rules` carries `Roster`/`RosterHasUser`; `prompt.Messages` calls
  `ExpandAll` for every block, so scene, party, universe-reaction, image-textgen,
  and debug-preview surfaces share the expansion.
- `chat/prompt_rules.go` builds the roster from the full party table
  (disabled/offstage included), resolves each character with
  `identity.DisplayName`, and resolves the user row to its persona character or
  the profile name. Unnamed rows are skipped.
- Party builders keep the per-call `{{party}}` expansion (single name vs group
  list) before handing blocks to `prompt.Messages`.
- `{{self}}` resolves at block/render time (not in `prompt.Messages`) so a
  multi-character party prompt names each sheet correctly.
- Tokens stay literal when the surface has no roster (or `allnotuser` would be
  empty), so a missing context/typo is visible.
- Tests: each token, user inclusion/exclusion, deleted-user-row behavior,
  disabled/offstage inclusion, no-roster literals, no `{{party}}` leakage into
  the main scene prompt, and `{{self}}` for universe + character surfaces.

## Docs

Landed in `docs/systems.md` (Macros), the archive checkpoint log, `AGENTS.md`,
and the universe/character templates' inline macro hints.
