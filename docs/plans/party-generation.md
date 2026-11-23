# Party and Universe Generation Design

**Status:** implemented (authoritative for prompt semantics). Scroll/cache
identity, TTL, and min/max windows are defined in `scrollcache-identity.md`;
where the two documents differ on cache behavior, `scrollcache-identity.md`
wins. The D-061 settings migration has landed: the old
`party_single_response_*` / `universe_*` keys are removed, and generation text
lives under `party_generation` / `universe_generation`.

> **Window update:** [scroll-budget.md](scroll-budget.md) removes the chat
> `min_window`; a call's budget is MCW (chat override → connection
> `context_size` → default) with the hard-requirement + AT buckets. The
> `party_specialized` short-format window is unchanged and remains its own
> explicit target.

## The two pipelines

These are separate systems and must never be described as one prompt path.

1. **Party generation** (`party_generation`) produces party turns: individual
   member calls or one consolidated grouped call.
2. **Universe generation** (`universe_generation`) produces the universe's
   response to party turns. It has three modes: `user`, `grouped`, and
   `individual`.

## Trigger selection and presence

Party selection is a separate step from prompt assembly. `party.settings.trigger_mode`
is `normal` (default) or `sticky`:

- **normal** ORs the member's concurrent triggers (turn counter, probability,
  single-turn keyword, toggled keyword) and has no onstage state. The UI hides
  the onstage/offstage control.
- **sticky** treats `state.present` as a scene variable. A keyword or toggled
  keyword match brings an offstage member back onstage (and reacts that turn);
  turn-counter/probability only fire while the member is onstage. The user
  (panel control) or an `OFFSTAGE` reply takes the member offstage.

Lore insertion stays trigger-based: casts and G5 are not filtered by
`state.present` in either mode; `enabled` is the cross-mode gate. A reaction
that is empty, omitted from a grouped response, or normalized to nothing by
regex produces no turn (the pending slot is discarded), so history never gains
a blank "silently present" row. Both single and grouped calls use `<turn>`
blocks; the top instruction is `single`/`group`, replaced by
`single_sticky`/`group_sticky` in sticky mode. `post_instruct` follows it, and
piggyback calls use `post_instruct_piggyback` instead. An empty block or a
free-text empty reply is silent; `OFFSTAGE` inside a block updates
`state.present` and clears a toggled trigger, though normal selection ignores
that state.

## Connection identity and specialization

For universe responses to party, piggybacking is valid when the call runs on
the **same resolved connection identity** as the normal universe/chat
connection:

```
base URL + secret account + model
```

Connection row IDs do not matter. Two connection rows that resolve to the
same URL, secret account, and model are the same shared connection; a
different URL, account, or model is a different connection and cannot reuse
the universe payload/cache.

Party generation piggybacks the universe payload when the call uses the
universe connection and `party_specialized.enabled` is false. A different
connection uses the short format automatically because it has no universe
instructions; it still uses its own scroll/cache structure.

### Party-generation specialization

- Universe connection + `party_specialized.enabled == false` → piggyback.
- Different connection → short format automatically.
- Universe connection + `party_specialized.enabled == true` → short format,
  with the cache warning.
- The short-format window comes from the connection's `party_specialized`
  when enabled, otherwise the connection's normal `context_size` (MCW).

### Universe-party specialization

- Piggyback when the universe party-response call uses the universe
  connection and that connection's `party_specialized.enabled` is false.
- A different universe party-response connection uses the short format
  automatically; enabling `party_specialized` forces it on the shared
  connection; otherwise the short format uses the connection's `context_size`
  (MCW).
- The short window is the resolved connection's `party_specialized` window,
  or its `context_size` (MCW) when specialization is off.
- The cache id follows the payload: a piggyback call uses the main cache
  entry, while a specialized call neither reads nor writes a provider response
  id (its short prompt is not the tracked prefix). See
  [../scrollcache.md](../scrollcache.md).

## Party generation payload

### Piggyback

1. Original static blocks through baked lore.
2. Scroll/COT through the cached append, minus the last four continuous turns.
3. Newly triggered references, including character data.
4. Transient reference block, including transient character data.
5. `[party_personality]` + `[party_example]` for the selected/triggered
   member(s); for grouped calls, each member's entries.
6. Last four continuous turns using `party_rows` grouping
   (`scroll.party_turn_grouping`, default `party_rows`).
7. `party_generation.single`/`group` (or `single_sticky`/`group_sticky` in
   sticky mode); both request a `<turn>` block.
8. `party_generation.post_instruct_piggyback` (reinforces the turn format
   after the cached prefix).

### Short

1. `party_generation.single`/`group` (or `single_sticky`/`group_sticky` in
   sticky mode).
2. Triggered lore.
3. ScrollCache history bounded by the connection's `party_specialized`
   window (or normal window when specialization is off).
4. `party_generation.post_instruct`.

`party_personality`/`party_example` are generation-specific fields, not a
second copy of the G5 `description`/`notes`/`entries` data. G5 character data
reaches the piggyback payload through the normal lore pipeline.

## Universe generation payloads

### `universe_response = user`

There is **no separate universe reaction call**. When the user sends a
message:

- committed party turns are already placed before the user turn;
- the next universe payload contains the party turns followed by the user
  turn, so the universe answers everyone at once;
- `universe_generation.party.post_instruct` is prepended to the normal
  post-instruction block of that user payload;
- `party.pacing` is **not** inserted into the user message;
- `universe_generation.user.header/footer` wrap the user message;
- `universe_generation.user.final_instruct` applies.

### `universe_response = grouped`

One universe call answers the consolidated party turns:

1. normal universe payload / cached prefix;
2. the party message(s), wrapped by
   `universe_generation.party.header/footer` (the consolidated group is one
   wrapped block);
3. `party.pacing`;
4. `party.post_instruct`;
5. `universe_generation.party.final_instruct` is **always** inserted. It
   summarizes `{{party}}`'s present-tense actions and dialogue
   (`ACTORS`/`ACTION`/`DIALOGUE`/`CHANGES`, with `NO CHANGE` when the scene
   did not advance).

### `universe_response = individual`

One universe call per party turn (rare). Same shape as grouped, with each
party turn wrapped individually by `party.header/footer`; pacing, post, and
the party final instruction apply to that single reaction.

Pacing is a permission line, not a gate on the final instruction.

### Wrappers

- `universe_generation.party.header/footer` wrap the party message(s) in
  separate universe-to-party calls.
- `universe_generation.user.header/footer` wrap the user message in normal
  universe calls.
- `party_prefix`/`party_suffix` remain the history-message wrap for
  party-authored posts; they are independent of the universe wrapper.
- In `universe_response = user`, party turns are committed history, so they
  use `party_prefix/suffix`; `party.header/footer` is not applied to them.

## Entity fields

Plain optional text; render only when non-empty. No triggers attached.

- Character: `personality` and `example`. They are the party-generation
  `[party_personality]` / `[party_example]` source. `description`, `notes`,
  and `entries` stay in the G5 lore pipeline.
- Universe: `example` and `party_example`. `example` is the normal universe
  example; `party_example` is the party-generation specific block.
- Party generation includes the personality/example block; it is not a
  duplicate of the G5 character data.

## Universe party-response connection

Connection data never goes into a universe card or the shipped defaults.
Connections are profile-scoped, and universe cards are shareable across
profiles.

Profile-database table (landed in profile schema v6; the current profile schema
is v8):

```
universe_override
  universe    TEXT PRIMARY KEY   -- universe name (folder/display name)
  config      TEXT NOT NULL      -- JSON overrides, currently
                                 -- {"universe_generation":{"party":{"connection_id":N}}}
  created_at  INTEGER NOT NULL
  updated_at  INTEGER NOT NULL
```

Resolution order for the universe party-response connection:

1. per-profile, per-universe override row;
2. profile default `user.config.universe_generation.party.connection_id`;
3. the chat/universe connection.

The profile default is the normal place to configure it; the per-universe
row is only for exceptions. The universe card never carries a connection ID.

## Removed keys

The migration replaces these old keys and their profile/chat overrides:

- `party_single_response_pre`, `party_single_response_post`
- `party_group_response_pre`, `party_group_response_post`
- `universe_party_response_method`
- `universe_response_party_pacing`
- `universe_user_response_pre`, `universe_user_response_post`
- `universe_singleparty_response_pre`, `universe_singleparty_response_post`
- `universe_groupparty_response_pre`, `universe_groupparty_response_post`
- `party_generation.max_history_context` → connection `context_size` (MCW)
  + `party_specialized`
- `universe_generation.party.max_history_context` → connection
  `party_specialized` or the connection's normal window
- `party_generation.universe_specialized` / `force_specialized` → removed;
  specialization is the connection's `party_specialized.enabled`
- `final_universe_instruct` → `universe_generation.user.final_instruct`
- add `universe_generation.party.final_instruct`

No compatibility mapping; this is pre-release.

## Known UI gaps

None of the original gaps remain: swiping keeps the committed group visible
above the carousel (D-058), the turn-details Thinking tab shows reasoning
(D-059), and the party-settings form exposes the generation blocks and
connection window (D-060). Block-level regeneration of consecutive party replies
stays deferred (D-084).
