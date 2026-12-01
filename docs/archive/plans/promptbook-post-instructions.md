# Promptbook post instructions and scoping

> **Status:** archived 2026-11-27. Landed/superseded record: frozen history,
> not current behavior. Any `Remaining`, `Open questions`, `Gaps`, unchecked
> box, or deferred list below is closed or carried in [PLAN.md](../../plans/PLAN.md);
> never read it as pending work.

**Status:** Landed 2026-11-23. Frozen record; see the banner above.

## Goal

Promptbook entries should be insertable in two places:

1. **Instruction (current)** - the static block after card instructions and
   before the scenario instruction. Cached with the static prefix.
2. **Post instruction (new)** - a volatile tail block, after the history and
   near the final instruction. Re-evaluated per pull, so it can be scoped to a
   generation surface without affecting the cached prefix.

The shipped `Image trigger` and `User agency` presets should move to the post
placement and be scoped to the user/main reply only.

## Existing shape

- `promptbook` table: `name`, `note`, `text`, `placement`, `scope`,
  `created_by`, `version`, `position`, timestamps (profile schema v18).
- `promptbook.Manager` CRUD + `Resolve`; profile refs
  (`user.config.promptbook`) and chat refs (`promptbook.refs`); per-chat
  `toggles.promptbook`.
- `scroll/contributors.go` `contributePromptbook` appends static blocks via
  `SourceUserSupplement`; `contributePromptbookPost` appends tail blocks via
  `SourceUserPostSupplement`.
- `scroll/contributors.go` `contributeScenario` and
  `contributePostInstructions` append volatile post blocks; the chat/party
  builders append their own final instruction after the Scroll payload.
- `chat/universe_prompt.go` `splitUniversePayload` partitions the Scroll payload
  into the cached prefix, chat turns, and card/scenario post instructions. The
  post promptbook source is explicitly excluded there so it cannot leak into
  the cached prefix.

## Implemented shape

The promptbook entry has two fields (one storage row, not a new table):

- `placement`: `instruction` (default) or `post`.
- `scope`: a multi-select set of `user`, `party`, `universe`. All three
  selected is the default; there is no separate `all` value.

A new `SourceUserPostSupplement` block carries placement/scope. A new
`contributePromptbookPost` contributor appends post entries to `e.post` in
`position` order after the card/scenario post instructions. The final
instruction remains last.

`splitUniversePayload` treats `SourceUserPostSupplement` as a post block, not
part of the cached prefix. Each caller filters by its surface:

- main scene reply: entries containing `user`
- party reaction: entries containing `party`
- separate universe reaction: entries containing `universe`

The volatile tail is not cached, so carrying all scoped post blocks in the
payload and filtering at assembly keeps the shared piggyback prefix intact.

## UI and sharing

- Promptbook editor: `placement` and a scope checkbox group; default to
  `instruction` and all three surfaces.
- Chat attach list: placement/scope badges and the same per-chat toggle.
- New-chat/profile default pickers: include both placements.
- Promptbook JSON bundles carry the fields; imports default missing values to
  `instruction` and all three surfaces.
- Seeded presets:
  - `Image trigger`: `placement=post`, `scope=user`.
  - `User agency`: `placement=post`, `scope=user`.
  - New/reset profiles only; existing entries are not rewritten.

## Confirmed design (2026-11-23)

- **Scope is multi-select**: `user`, `party`, `universe`. All three selected is
  the default and means every prompt. There is no separate `all` value.
  `user` = the main scene reply; `party` = party-generation calls;
  `universe` = separate universe-reaction calls.
- **Post order**: scenario post instruction -> card post instructions -> scoped
  promptbook post entries -> action writer -> final instruction.
- **Seed migration**: new/reset profiles only. The shipped `Image trigger` and
  `User agency` presets become `post` + `user` in
  `defaults/defines/instructions.json`; existing profile entries keep their
  current placement/scope and are not rewritten.

## Implementation (landed 2026-11-23)

1. **Storage and manager**
   - Profile schema v18: add `promptbook.placement TEXT NOT NULL DEFAULT
     'instruction'` and `promptbook.scope TEXT NOT NULL DEFAULT
     '["user","party","universe"]'`.
   - `promptbook.Entry`/`storage.PromptbookRecord` gain `Placement string` and
     `Scope []string`; store scope as a JSON array.
   - `Manager.Upsert` validates `instruction|post`, dedupes scope values, and
     normalizes an empty scope to all three surfaces. `fromRecord`/bundle
     import default missing values to instruction/all.
2. **Scroll blocks**
   - Add `scroll.Block.Scope []string` (JSON `scope,omitempty`) and
     `SourceUserPostSupplement`.
   - Add `contributePromptbookPost` after `contributePostInstructions` and
     before `contributeActionWriter`. The existing `contributePromptbook`
     handles only non-post entries. Both share one resolved-entry cache on
     `rebuildEnv`.
3. **Assembly and scoping**
   - `splitUniversePayload` skips `SourceUserPostSupplement` (it must never fall
     into the cached prefix); add `promptbookPostsFor(blocks, surface)` to
     collect matching post blocks.
   - `reactionPlan` gains `promptbookPost []scroll.Block`.
     `layoutUniverseUser` appends user-scoped entries after
     `postInstructions`; universe reaction layouts append universe-scoped
     entries after the party post; party layouts append party-scoped entries
     before the party post. The final instruction stays last.
   - `partyPiggybackMessages`/`partyShortMessages` and `universePlan` pass the
     filtered blocks.
4. **API/UI**
   - Promptbook routes/types expose placement/scope.
   - Editor: placement select + a three-checkbox scope group (default all).
   - Chat attach list and profile default picker show placement/scope badges.
   - Sharing bundle carries both fields.
5. **Seeds**
   - `defaults.PromptbookPreset` gains placement/scope. `Image trigger` and
     `User agency` become `post` + `["user"]` for new/reset profiles only.
6. **Verification**
   - Storage migration/CRUD, manager normalization, seed fields.
   - Scroll contributor placement/order; scope filtering for main/party/universe
     and no piggyback leak.
   - WebUI tests/build and docs regeneration.

## Test plan

- Promptbook manager/store round-trips placement/scope; JSON bundle import
  defaults missing fields.
- Scroll payload: post promptbook blocks are volatile, after card/scenario post
  instructions, and never in the cached prefix.
- Scope filtering: main reply sees `user` entries; party sees `party` entries;
  universe reaction sees `universe` entries; no cross-leak in piggyback.
- Toggles still disable individual entries.
- Seed migration updates only the intended shipped entries.

## Out of scope

- Replacing the existing static promptbook path.
- A second promptbook table or a parallel attach list.
- Changing the regex/lorebook scoping models.
- Generalizing scope to every instruction source; that is D-127, a separate
  low-priority consideration.
