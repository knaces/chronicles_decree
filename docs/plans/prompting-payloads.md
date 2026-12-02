# Prompting scopes, payloads, and view transforms

Open work for D-112, D-127, and D-135; deferred lead D-161. Owners: `server/src/scroll/`, new `server/src/promptscope/`, `server/src/promptbook/`, `server/src/chat/`, `webui/app/src/components/chat/`, and `webui/app/src/components/library/`. Connection cache grouping is D-160 in [connections.md](connections.md).

## D-112 - view pipeline macros/regex

- Apply live macros and response regex to rendered history text (display-only) so the view matches the transformed prompt.
- Build on the existing rich-text formatting; no storage or submission change.
- Macros stay live at prompt assembly; this is a renderer change, not a second prompt pipeline.

## D-127 - instruction scoping

### Decisions

- Scope every instruction source to `user|party|universe`; both static and volatile sources honor the scope.
- Empty or omitted scope means every surface. Explicit invalid values fail validation; they are never silently dropped.
- Lore surface scoping is deferred. `lorebooks.Spec.Scope` already means trigger text/method scope, so a future lore feature needs a separate `surfaces` field plus per-surface trigger evaluation.
- Image textgen is not a fourth surface in this plan. It reads the scenario instruction as the `user` surface until a dedicated image surface is justified.

### Contract

- New `server/src/promptscope/promptscope.go` owns `Surface`, `Set`, `All`, `Normalize`, `Decode`, `Encode`, and `Includes`. No other package defines the surface list or order.
- `universe.InstructionSet.Scope` and `universe.Scenario.Scope` are `promptscope.Set` with `json:"scope,omitempty"`. A scenario scope covers both `instruction` and `post_instruction`.
- `promptbook.Entry.Scope` becomes `promptscope.Set`; scope applies to `instruction` and `post` placements. Delete the "instruction entries ignore scope" rule.
- `Required` instruction sets stay always-on within their scope. Toggles filter first, scope filters second; scope never makes a required set cross-surface.
- `scroll.Block.Scope` becomes `promptscope.Set` for diagnostics. The engine filters contributors; chat never re-filters a promptbook post.
- The Scroll engine is keyed by `(chatID, cache identity, surface, grouping)`. The effective grouping mode is part of the engine key when it differs from the chat default; `party_rows` short formats keep their own state. `rebuildEnv.surface` gates card base/post, scenario, and promptbook instruction/post. Unscoped sources (card example, chat define, party cast, action writer, lore for now) stay on every surface. Engines stay lazy: a chat with no party/universe calls builds only the user surface.
- Replace the context-window variants with one request:
  `scroll.Window{ConnID, Surface, Grouping}` and `Manager.Window(ctx, chatID, req)`.
  `Grouping` is empty for the chat setting or `scroll.GroupPartyRows` for short formats.
- Every reaction path pulls its own surface payload: scene and universe-user = `user`; party piggyback/short = `party`; universe party/short = `universe`.
- A surface with different static/scroll blocks produces a different prefix hash and cache key. Post-only scope differences do not split the prefix because post is volatile.
- `chat.promptbookPostsFor` and the chat-side scope filter are deleted. `splitUniversePayload` returns card/scenario post and promptbook post slices already filtered by the engine.
- Cache hints and response ids take the surface until D-135 moves them to profile entries.

### Surface paths

| Call | Surface | Grouping | Base payload |
|---|---|---|---|
| Scene/main user reply | `user` | chat setting | user engine |
| Party piggyback | `party` | chat setting | party engine |
| Party short | `party` | `party_rows` | party engine |
| Universe reply to party | `universe` | chat setting | universe engine |
| Universe short | `universe` | `party_rows` | universe engine |
| Image textgen scenario read | `user` | none | D-135 image profile |

### Phases

1. Add `promptscope` and its tests. Keep `promptbook` wire/storage JSON unchanged by delegating normalize/encode/decode.
2. Move `promptbook.Entry.Scope` to the shared type. Scope both placements; update import equality and the scope help text.
3. Add card scopes: `InstructionSet.Scope`, `Scenario.Scope`, `Universe.Validate` normalization/rejection, and UI types. Guided output stays scope-free (all surfaces); users set scope in the editor.
4. Add the Scroll surface engine and `Window` request. Filter contributors in `contributeCardInstructions`, `contributePostInstructions`, `contributeScenario`, `contributePromptbook`, and `contributePromptbookPost`. Update the contributor/golden order tests and cache tests.
5. Update chat reaction builders to pull their surface payloads; remove `promptbookPostsFor`; make cache hint/response-id helpers surface-aware. Filter the image-textgen scenario read through `promptscope.User`.
6. Add one shared scope control in `webui/app/src/components/library/instruction-scope.ts`; use it in `promptbook-library.ts`, `universe-rules-views.ts`, and the scenario body in `scenario-fields.ts`. No second copy of the surface labels.
7. Update subsystem docs after the code lands: `docs/subsystems/prompting.md` (scope invariant), `prompting-scroll.md` (surface cache identity), and `libraries.md` (promptbook static scope).

### Files

| Area | Owner files | Change |
|---|---|---|
| Scope type | new `server/src/promptscope/promptscope.go` | surface enum, ordered set, normalize/decode, includes |
| Promptbook | `server/src/promptbook/promptbook.go`, `promptbook_test.go` | shared set, both placements, remove local constants |
| Cards | `server/src/universe/types.go`, `universe/manager_test.go` | instruction/scenario scopes, validation, JSON compatibility |
| Engine | `server/src/scroll/engine.go`, `contributors.go`, `rebuild.go`, `payload.go` | surface engine key, `Window`, contributor filtering |
| Chat | `server/src/chat/prompt_identity.go`, `universe_prompt.go`, `party_prompt.go`, `image_prompt.go`, `preview.go` | surface pulls, remove post filtering, surface cache helpers, image scenario scope |
| UI types | `webui/app/src/api/types-universe.ts`, `types-settings.ts` | `scope?: string[]` on card and promptbook shapes |
| UI controls | new `webui/app/src/components/library/instruction-scope.ts`, `promptbook-library.ts`, `universe-rules-views.ts`, `universe-editor.ts`, `scenario-fields.ts` | one scope control, list/meta text, editor patches, new-row defaults |
| Docs | `docs/subsystems/prompting.md`, `prompting-scroll.md`, `libraries.md` | post-implementation contract updates |

### Tests

- `promptscope`: empty -> all; canonical order; duplicate collapse; unknown value rejects; `Includes` nil/empty behavior.
- Promptbook: scope applies to instruction and post; import equality includes scope; stored JSON round-trips; old rows decode to all.
- Universe: omitted scope -> all; explicit partial scope survives save/load; invalid scope fails validation; required + scoped still always-on for that surface.
- Scroll: user/party/universe payloads include only their blocks; post-only differences keep one prefix hash; static differences split the hash; grouping wraps only present blocks; contributor order unchanged; a scope edit dirties every surface engine through the existing notify path.
- Chat: scene sees user-only, party piggyback/short sees party-only, universe replies see universe-only, no leakage through `splitUniversePayload`; promptbook static scope no longer ignored; image textgen includes a scenario instruction only when its scope includes `user`.
- UI: scope control renders the shared labels, emits the selected set, and the card/promptbook editors save it.

### Failure modes

- An invalid scope value rejects the card/promptbook write; it does not disappear from the prompt silently.
- An omitted scope is all surfaces, not none. Do not use an empty slice to mean "hidden".
- A scoped static instruction changes the provider prefix. Never reuse a scene cache id for a surface whose static/scroll blocks differ.
- Post-only scope differences do not change `prefixHash`; do not add volatile post blocks to the hash.
- A required instruction is always-on only for its own scope; the scope is not a second toggle.
- Existing promptbook entries that had a scope while placed as `instruction` begin honoring it after D-127. This is intended but is a visible behavior change.
- Lore remains surface-agnostic until the deferred follow-up; do not overload `lorebooks.Spec.Scope`.
- The main user reply (`layoutUniverseUser` in chat) is the `user` surface, not `universe`. The surface is the reply's audience, not the card section that produced it.

## D-135 - engine-built short-payload shapes

Priority: structural. Land after D-127 and D-160 phase 1; immediate payoff is low because specialized prompts change nearly every turn, but the cache-id correctness bug is real.

### Problem

Party-short, universe-short, and image-textgen prompts are assembled in `chat` from a Scroll payload whose `prefixHash`/response id describe a different block list. `partyShortMessages` currently writes the party entry id anyway, so the next short call can resume a provider chain that was never sent. Universe-short and image-textgen store no id, but their token accounting and preview metadata are still wrong. The main scene reply itself is a `layoutUniverseUser` shape built outside the engine, and piggyback party reactions overwrite its stored response id because both use the same identity entry.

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
- Before profiles exist, remove `rememberResponseID(..., short=true)` from the party-short path and pin the no-write behavior with a test. After profiles exist, the same call writes only its own `party-short` entry.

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

1. Add the profile contract, `Payload.Kind`/`PrefixHash`, `scroll.TrimBlocks`, and the scene profile registration. Keep scene behavior identical; add hash/round-trip tests.
2. Move `reactionPlan` order into `scroll.ProfilePlan`. Convert `partyMessages` and `universeResponseMessages` to return a profile instead of a `short`/`specialized` bool. Update `party_turns.go` and `party_universe.go` to apply/store per profile.
3. Give `scene` and `party-piggyback` their own profile entries. Update the piggyback cache test: the reaction must not overwrite the scene id; the prompt cache key may still match.
4. Build the image-textgen block list and profile. Route `{{image_model}}` through `prompt.Rules.ImageModel`/`macros`, not a post-pass that the hash cannot see. Image textgen may store an id on `image-textgen` only; scene/party entries stay untouched.
5. Add profile metadata to `PayloadPreview`/`PartyPayloadPreview` (kind, prefix hash, total tokens, cache key) and update the debug inspector.
6. Update subsystem docs: `prompting.md` (payload contract/profile), `prompting-scroll.md` (cache entries by profile), and `docs/subsystems/chat-reply.md` if the reaction flow text changes.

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

1. D-127 phases 1-5 establish the shared surface contract and surface payloads.
2. D-160 phase 1 (cache variant key in `api`) should land before D-135 so profile keys include reasoning/router variants from day one.
3. D-135 phases 1-4 build profiles on the D-127 surface payloads and the D-160 cache key.
4. D-160 phases 2-3 add the cache-group route and Settings -> Connections table/highlight.
5. D-127 phase 6 and UI/doc updates can follow in parallel; no runtime dependency.
