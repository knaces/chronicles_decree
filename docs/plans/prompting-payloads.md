# Prompting scopes, payloads, and view transforms

Open work for D-112 and D-135; deferred lead D-161. Owners: `server/src/scroll/`, `server/src/chat/`, `webui/app/src/components/chat/`, and `webui/app/src/components/library/`.

## D-112 - view pipeline macros/regex

- Apply live macros and response regex to rendered history text (display-only) so the view matches the transformed prompt.
- Build on the existing rich-text formatting; no storage or submission change.
- Macros stay live at prompt assembly; this is a renderer change, not a second prompt pipeline.

## D-135 - engine-built short-payload shapes

Priority: structural. D-127 and D-160 phase 1 landed; immediate payoff is low because specialized prompts change nearly every turn, but the cache-id correctness bug was real.

### Problem

Party-short, universe-short, and image-textgen prompts were assembled in `chat` from a Scroll payload whose `prefixHash`/response id described a different block list, so a short call could resume a provider chain that was never sent and preview token metadata was wrong. Phases 1-4 replaced that with profile shapes. Remaining gap: `PayloadPreview`/`PartyPayloadPreview` still omit profile kind, prefix hash, total tokens, and cache key, so the debug inspector cannot expose the profile that will run.

### Contract

- `server/src/scroll/profile.go` owns `ProfileKind`, `ProfilePlan`, and the per-kind block order. `chat.reactionPlan.blocks()` moves here; chat fills semantic parts and never reorders a profile.
- `ProfileKind`: `scene`, `party-piggyback`, `party-short`, `universe-party`, `universe-short`, `image-textgen`.
- `scroll.Payload` gains `Kind ProfileKind` and `PrefixHash string`. `Kind` defaults to `scene`; an empty profile kind is never treated as a specialized shape.
- `scene` is the main user reply (`layoutUniverseUser`): base prefix, active info, wrapped turns, optional deferred notice/party post, card/scenario post, promptbook post, final. It is a profile shape, not the raw engine payload.
- `ProfilePlan` carries the shared pieces (base prefix, lore, turns, profile, active/member info, example, wrapped turns, post instructions, promptbook post, notice, main reply, reactions, header/footer, pacing, post, final, pre). Two boundaries are explicit:
  `TrimPrefix` protects leading blocks from trimming; `HashPrefix` is the block count covered by the provider cache hash.
- `Manager.RenderProfile(ctx, chatID, connID, plan)` resolves the surface/identity/counter, builds the exact block list, trims it, fills every zero `Tokens`, computes `TotalTokens`, `PrefixHash`, `PromptCacheKey`, and the reusable response id, and returns the payload.
- Move the trim implementation from `chat/prompt.Budget` to `scroll.TrimBlocks`; keep `prompt.Budget` as a thin delegating wrapper so existing callers/tests keep one budget path.
- Engine state and cache entry are keyed by `(chatID, identity, profileKind)`. Each entry stores the current `prefixHash` and `previousResponseID`; an id is reused only when the stored hash equals the current profile hash.
- `PromptCacheKey` stays prefix-derived: `cd-` + hash(chatID + identity + prefixHash). Two kinds with the same prefix share the provider cache key but never share a response id.
- `applyProfileHints` replaces the surface-specific cache wrappers; `rememberProfileResponseID` stores on the profile kind. Callers apply hints from the profile they are about to send, never by pulling a second payload. Specialized calls never write the scene entry.
- The party-short path never calls `rememberResponseID(..., short=true)`; after profiles, the same call writes only its own `party-short` entry.

### Profile order

| Kind | Surface | Block order | Hash prefix |
|---|---|---|---|
| `scene` | `user` | base prefix, active info, wrapped turns, deferred notice/party post, card/scenario post, promptbook post, final | base prefix |
| `party-piggyback` | `party` | base prefix, active info, party profile, turns, main reply, pre, example, member info, promptbook post, post | base prefix |
| `party-short` | `party` | pre, example, lore, party profile, member info, turns, main reply, promptbook post, post | pre + example + lore + profile + member info |
| `universe-party` | `universe` | base prefix, member info, turns, main reply, reactions, pacing, post, promptbook post, final | base prefix |
| `universe-short` | `universe` | lore, member info, turns, main reply, reactions, pacing, post, promptbook post, final | lore + member info |
| `image-textgen` | `user` | pre, style, scenario, history, focus | pre + style + scenario |

- `scene` and `party-piggyback` keep the base prefix hash. Do not re-hash after inserting their tail blocks.
- `party-short` and `universe-short` hash only their stable leading blocks; history and the current reply tail are volatile.
- `image-textgen` hashes the fixed pre/style/scenario blocks; history/focus are volatile.

### Phases

Checkpoint: phases 1-4 and 6 landed in `b2f6471`; server and web suites were green at that commit. Phase 5 remains.

1. [x] Add the profile contract, `Payload.Kind`/`PrefixHash`, `scroll.TrimBlocks`, and the scene profile registration. Keep scene behavior identical; add hash/round-trip tests.
2. [x] Move `reactionPlan` order into `scroll.ProfilePlan`. Convert `partyMessages` and `universeResponseMessages` to return a profile instead of a `short`/`specialized` bool. Update `party_turns.go` and `party_universe.go` to apply/store per profile.
3. [x] Give `scene` and `party-piggyback` their own profile entries. Update the piggyback cache test: the reaction must not overwrite the scene id; the prompt cache key may still match.
4. [x] Build the image-textgen block list and profile. Route `{{image_model}}` through `prompt.Rules.ImageModel`/`macros`, not a post-pass that the hash cannot see. Image textgen may store an id on `image-textgen` only; scene/party entries stay untouched.
5. [ ] Add profile metadata to `PayloadPreview`/`PartyPayloadPreview` (kind, prefix hash, total tokens, cache key) and update the debug inspector. Open gap: `server/src/chat/preview.go` still exposes only blocks/messages/body plus tail/budget counters.
6. [x] Update subsystem docs: `prompting.md` (payload contract/profile), `prompting-scroll.md` (cache entries by profile), and `docs/subsystems/chat-reply.md` if the reaction flow text changes.

### Files

| Area | Owner files | Change |
|---|---|---|
| Profile contract | new `server/src/scroll/profile.go`, `payload.go` | kinds, plan, order table, trim, hash, token fill |
| Engine/cache | `server/src/scroll/engine.go` | profile cache entries, `SetProfileResponseID`, prefix gate |
| Budget | `server/src/scroll/budget.go` or new `trim.go`, `chat/prompt/prompt.go` | move trim implementation; delegate `prompt.Budget` |
| Reaction planners | `server/src/chat/reaction_prompt.go`, `party_prompt.go`, `universe_prompt.go` | use `scroll.ProfilePlan`; no local order table |
| Reaction flow | `server/src/chat/reply.go`, `regenerate.go`, `party_turns.go`, `party_universe.go` | apply hints from the built profile, per-kind response id, remove short bool |
| Image | `server/src/chat/image_prompt.go`, `image_pipeline.go`, `chat/prompt/prompt.go` | blocks, image profile, `ImageModel` rule |
| Preview | `server/src/chat/preview.go` | profile metadata |
| Tests | `server/src/chat/reaction_cache_test.go`, `reaction_prompt_test.go`, `image_test.go`, new `scroll/profile_test.go` | exact hash, id isolation, token accounting |

### Tests

- `party-short` profile hash equals the hash of the sent leading blocks, not the full party payload; a static instruction absent from the short prompt changes nothing.
- `party-short` stores `resp-party` on `party-short` only; scene and universe entries stay untouched.
- `party-piggyback` uses its own entry; a party reaction id never overwrites the scene id. The party prompt cache key still matches the scene when the base prefix matches.
- `universe-short` and `image-textgen` round-trip an id only when the prefix hash is unchanged.
- A profile with a changed prefix hash drops the previous id even when the block text total is unchanged.
- `RenderProfile` fills `Tokens` for caller-created blocks and reports `TotalTokens` after trimming.
- The main reply applies hints from its returned `scene` profile, not from a second `ContextWindow` pull.
- `prompt.Budget` still passes its existing trim tests through `scroll.TrimBlocks`.
- Preview includes profile kind/hash/token metadata for party, universe, and image shapes.

### Failure modes

- A profile that reuses a base prefix must use the base `PrefixHash`; re-hashing after inserting tail blocks invalidates every id.
- `TrimPrefix` and `HashPrefix` are different boundaries. Piggyback protects party profile blocks from trimming but hashes only the scene prefix.
- Hashing must run before macros/render transforms if those transforms are not deterministic; keep the hash over the stored block text, not provider messages.
- An empty prefix hash disables id reuse. Never fall back to another profile kind's id.
- A specialized call that cannot produce a profile must store no id. Returning the scene id is the bug this item fixes.
- Moving `reactionPlan` must preserve exact block order; update the order tests before changing callers.
- `{{image_model}}` must expand inside the one prompt path; a post-render replace would make the profile hash and sent text diverge.
- Image textgen must not touch the scene or party response-id chain even when it runs on the same connection identity.

### Open questions

- Should `party-piggyback` reuse the scene response id when the hash matches, or always use its own chain? Recommendation: own chain; the tails differ and a response id identifies a transcript, not only a prefix.
- Should image textgen store ids at all? Recommendation: yes on `image-textgen`, because the fixed prefix is exact; disable later if providers mishandle it.
- Is a dedicated `image` surface needed for scenario scope? Recommendation: defer; treat image textgen as the `user` scene until a real second image consumer exists.

## D-161 - lore surface scoping (deferred lead)

- Add a `surfaces` field to lore entries; keep `lorebooks.Spec.Scope` for trigger text/method scope.
- Filter matches by the active surface before selection. Baked/static lore then changes the surface prefix and cache key.
- Evaluate and budget each surface independently; `ignore_budget` remains per surface.
- Verify cadence, turn counts, recursion, and transient re-roll per surface before authorizing; do not reuse the chat-scoped append path blindly.
- Owner files: `server/src/lorebooks/spec.go`, `evaluate.go`, `scroll/contributors.go`, and the lorebook editor UI.

## Sequencing

1. D-135 phase 5 exposes the already-built profile metadata in preview/debug; no runtime dependency.
2. D-112 is independent of profiles and can follow.
