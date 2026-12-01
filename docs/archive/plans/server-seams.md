# Server seams: one parser/resolver per concept

> **Status:** archived 2026-11-27. Landed/superseded record: frozen history,
> not current behavior. Any `Remaining`, `Open questions`, `Gaps`, unchecked
> box, or deferred list below is closed or carried in [PLAN.md](../../plans/PLAN.md);
> never read it as pending work.

**Status:** Landed 2026-11-25. Frozen record; see the banner above.

## Goal

Collapse the remaining duplicated server rules into one owner per concept so
they cannot drift silently:

- one stream-generation loop, with per-surface events/gates as hooks;
- one party connection selector + one stale-default fallback;
- one image-options parser on `api.ResolvedConnection`;
- one output-cap definition;
- one cache-identity formula;
- one lore-header formatter/constants;
- one focus-alias table and one local-host predicate;
- one connection capability predicate set.

Behavior changes are out of scope. Every slice is a pure refactor that existing
tests must keep green, plus a focused test for the newly named owner. The only
intentional behavior change is the party stale-id fallback being applied to the
universe party phase (see Open questions).

## Verified current path

### R-212 stream loops

| Function | File:line | Gate/events | Error policy |
|---|---|---|---|
| `streamGeneration` → `streamMember` | `chat/generation.go:182-243` | gate on main/party target; reasoning kind depends on `member`; text via gate | returns error |
| `streamUniverse` | `chat/party_universe.go:115-193` | gate `TargetToPartyResponse`; hardcodes party reasoning/start/done; text via gate | deletes draft, emits `PartyError`, returns `nil` |
| `streamPartyRaw` | `chat/party_universe.go:197-236` | no gate; emits `PartyDelta`/`StreamPartyGroup` | returns error to caller |

All three duplicate: `gen.noteDelta`, raw/thinking builders, job-vs-transport
dispatch, `beginStream`/`endStream`, gate close, reasoning assignment, and the
`final == "" → raw` fallback. Retry already lives only in
`JobManager.call` (`chat/jobs_calls.go:19-77`), so the helper must keep the
job/transport split.

### R-213 party connections

- Shared owners already exist: `validateConnection`, `resolveConnection`,
  `generationFor` (`chat/connections.go:25-83`) and `prepareGenerationFor`
  (`chat/generation.go:159-171`, `0` = chat connection).
- Duplicated wrappers: `partyMemberConnectionID` and
  `preparePartyMemberGeneration` (`chat/party_prompt.go:218-257`),
  `partyGroupConnectionID` and `partyGroupGeneration` (`:230-235`, `:276-288`),
  the roster lookup in `preparePartyGeneration` (`:260-271`), the universe
  phase's direct `prepareGenerationFor` (`chat/party_universe.go:33,71`), and
  the debug preview (`chat/preview.go:97-135`).
- Precedence (single member): member card `pm.Cfg.ConnectionID` > chat party
  response override > profile party-response default > chat. Grouped party:
  `GroupConnection == party` ? party-generation chain : chat. Both generation
  paths retry with `connID 0` when a positive inherited id is stale.

### Image options / output cap

- `chat/image_prompt.go:262-274` `imageOptionsFrom` reads only
  `params[api.SectionImage]`; `chat/image_pipeline.go:44` is its only consumer.
- `api.ChatOptionsFromParams` / `ResolvedConnection.ChatOptions`
  (`api/types.go:334-355`) already define the section-parser pattern; there is
  no image equivalent.
- Output cap is the same `max(max_tokens, max_completion_tokens)` expression in
  `httpapi/guided_routes.go:194-197` (fit check), `:269-272` (preview
  `output_cap`), and `api/kobold.go:145-150` (`max_length`). No method exists.
- Width/height/steps/CFG/negative/style are already single-owner in
  `ImageSettings`; entity and chat image surfaces only re-assemble
  `image.Request`.

### Cache identity / lore headers

- `scroll/engine.go:104-132` `identityFor` and
  `chat/prompt_identity.go:43-54` `generationIdentity` use the identical
  formula `Connection + "\x00" + secretAccount + "\x00" + Model`. Pool keys
  (`chat/pools.go:33-58`) intentionally differ (provider selector, APIID
  fallback, lowercased account) and stay separate.
- `lorebooks/render.go` formats the baked/transient headers and entry lines
  separately in `Render*` (`:11-35`, `:121-136`) and `Select*`
  (`:40-79`, `:140-164`), repeats header length literals in `Render*Limit`
  (`:85-104`, `:169-186`), and `scroll/contributors.go:285,301` hardcodes the
  same header strings.

### Predicates and aliases

- Capability table: `chat/connections.go:25-53`. Strays:
  `httpapi/guided_routes.go:176` inline `chat|multimodal` and
  `chat/image_pipeline.go:43` inline multimodal-image check.
- Focus: `imageFocusAliases` (`chat/image_prompt.go:185-191`), the base set in
  `canonicalFocus` (`:218-231`), and the full identity map `imageFocusTerms`
  (`chat/regex_commands.go:16-23`).
- Local-host: `api.IsLocalAddress` (`api/clientinfo.go:56-62`),
  `chat.isLocalProviderBase` (`chat/image_prompt.go:47-60`), and
  `image.isLocalIP`/`allowLocalResult` (`image/image.go:162-169,292-294`).
  The dispatcher's `isLoopback` is request-`RemoteAddr` only and stays.

## Decisions

1. **Identity owner is `api`.** Add
   `func (rc ResolvedConnection) CacheIdentity(secretAccount string) string`.
   `scroll.identityFor` and `chat.generationIdentity` become thin wrappers so
   the party suffix and the `sameIdentity` comparison stay where they are. Both
   packages already import `api`.
2. **Lore headers are exported data, not re-typed strings.** Add
   `lorebooks.BakedHeader` and `TransientHeader`, plus one internal writer used
   by `Render*`/`Select*`/`Render*Limit`. `scroll` subtracts the exported
   constants instead of literals. Output must be byte-identical.
3. **Image options mirror chat options.** Add
   `api.ImageOptionsFromParams` and `ResolvedConnection.ImageOptions()`, delete
   `chat.imageOptionsFrom`. No new request fields: numeric/negative/style knobs
   remain `ImageSettings` values (`B-212` settled that).
4. **`ChatOptions.OutputCap()` owns the cap.** It returns
   `max(MaxTokens, MaxCompletionTokens)`. Guided fit, guided preview, and the
   Kobold `max_length` mapping call it.
5. **Party connections get a pure selector and one resolver.**
   `partyConnectionChoice(settings PartySettings, pm *partyMember) int64`
   returns the id (`0` = chat) for a member or the group. One
   `resolvePartyGeneration(ctx, chatID, connID)` applies the stale-positive-id
   fallback to the chat connection. `preparePartyGeneration` keeps only the
   roster lookup; `partyMemberConnectionID`/`partyGroupConnectionID`/
   `preparePartyMemberGeneration`/`partyGroupGeneration` go away. Preview uses
   the selector and its existing secret-fetching message builder.
6. **One stream helper, hooks at the call site.** Add
   `streamOnce(ctx, gen, msgs, spec)` where `spec` carries job targets, an
   optional gate, and the reasoning/text emit functions. It owns delta
   stitching, `noteDelta`, `beginStream`/`endStream`, gate close, reasoning,
   and the raw fallback. Callers keep their post-error policy (the universe
   phase still converts an error into `PartyError` + `nil`).
7. **Focus aliases collapse into `canonicalFocus`.** Keep the alias map as the
   single table and add the base terms to it (`free` → `free`, etc.);
   `parseImageCommand` calls `canonicalFocus` instead of keeping the identity
   map. Command behavior is unchanged.
8. **Local-host rules compose, not merge.** Add
   `api.IsLocalHost(host string)` for hostname forms (`""`, `localhost`,
   `.local`, or a local IP). `chat.isLocalProviderBase` parses the URL and
   delegates; `image` keeps its extra `IsUnspecified` allowance as an explicit
   wrapper named for that difference.
9. **Capability predicates move to `api`.** `api.IsChatConnectionType` and
   `api.IsImageConnectionType` become the string predicates; `chat` helpers
   delegate. Guided's inline check and the image pipeline's inline multimodal
   check use them (the pipeline also keeps its `Config.Multimodal.Image`
   requirement as `api.IsNativeImageConnection`).
10. **R-211 is a separate, last slice.** The two `image.Request` builders
    (`chat/image_job.go:93-103,147-159`, `chat/entity_image.go:87-129`) differ
    in prompt source, textgen resolution, and persistence, so a shared stage
    must take explicit hooks. Do it only after the smaller seams land; it can
    be dropped without blocking `D-153` closure.

## Slices

Each slice is one commit and independently revertible. Run the slice's tests,
then `go build ./... && go vet ./... && golangci-lint run` and the full gate
before the final slice.

### P1 — cache identity (`CO-26`)

- `api/types.go`: add `CacheIdentity`; unit test for model/connection/account
  separation and empty account.
- `chat/prompt_identity.go`: `generationIdentity` delegates.
- `scroll/engine.go`: `identityFor` delegates (party/responses suffixes stay).
- Verify: `go test ./src/api ./src/chat ./src/scroll`.

### P2 — lore headers (`CO-28`)

- `lorebooks/render.go`: export `BakedHeader`/`TransientHeader`; one writer
  renders group/entry lines for `Render*`/`Select*`/`Render*Limit`.
- `scroll/contributors.go`: use the constants.
- Verify: golden/byte-equality tests (`go test ./src/lorebooks
  ./src/scroll`); the cache/prompt fixtures must not change.

### P3 — image options accessor (`R-214`/`CO-01`)

- `api/types.go`: add `ImageOptionsFromParams` + `ResolvedConnection.ImageOptions`.
- `chat/image_pipeline.go`: call `target.rc.ImageOptions()`; delete
  `chat.imageOptionsFrom`.
- Test: section absent / valid / malformed in `api`; existing image tests
  prove provider selection is unchanged.

### P4 — output cap (`CO-03`)

- `api/types.go`: `ChatOptions.OutputCap()`; use in `api/kobold.go` and both
  guided call sites.
- Test: cap table (`MaxTokens` only, completion only, both, zero) and the
  guided preview `output_cap` value.

### P5 — focus + local host (`CO-27`)

- `chat/image_prompt.go`: alias table includes base terms; `canonicalFocus`
  reads only it; `regex_commands.go` deletes `imageFocusTerms`.
- `api`: `IsLocalHost`; chat delegates; `image` wrapper keeps the unspecified
  allowance explicitly.
- Test: every alias/term still parses to the same focus; local-host table
  (localhost, `.local`, private IP, public IP, empty).
- Docs: update `configuration.md` CO-27 row.

### P6 — party connection chain (`R-213`/`CO-12`) — landed

- `chat/party_prompt.go`: `partyConnectionChoice` + `resolvePartyGeneration`
  own the precedence and stale-id fallback; member/group/regenerate/preview
  callers use them, and the old connection-id wrappers are deleted.
- `chat/party_universe.go`: universe party phase uses the same resolver.
- Tests: `TestPartyConnectionChoice` and
  `TestResolvePartyGenerationFallsBackToChat`.

### P7 — stream helper (`R-212`) — landed

- `chat/generation.go`: `streamOnce` + `streamSpec` own dispatch, begin/end,
  gate close, reasoning capture, and the empty-final raw fallback;
  `streamGeneration`/`streamMember` are thin callers.
- `chat/party_universe.go`: `streamUniverse` and `streamPartyRaw` use it and
  keep their own start/done/error events and draft cleanup.
- Test: `TestStreamOnceReasoningAndRawFinal`; existing reply/party/universe
  tests unchanged.

### P8 — capability predicates (`CO-27` remainder) — landed 2026-11-25

- `api`: add `IsChatConnectionType`/`IsImageConnectionType`/
  `IsNativeImageConnection`; `chat` delegates; guided and the image pipeline
  stop inlining type strings.
- Test: table for each predicate; guided route test still rejects an
  image-only connection.

### P9 (optional) — image stage (`R-211`)

- Extract one `imageStage` that takes prompt/negative/seed/focus plus a
  `nativeMessages` builder and invokes `driver.Native` or
  `driver.TwoStep`. Chat and entity keep their prompt builders, textgen
  resolution, persistence, and error mapping.
- Drop this slice if it would change prompt/negative rendering order.

## Acceptance

- Every listed duplicate has exactly one named owner, and the old wrappers are
  deleted (not deprecated).
- No wire/API or user-visible behavior changes; existing golden and reply
  tests pass without edits, except for assertions that intentionally inspect a
  moved symbol.
- Each slice leaves `go build/vet/test`, `golangci-lint`, docs check, and the
  WebUI gate green (WebUI is untouched but the repo gate runs it).
- `D-153` can be checked off after P8; P9 is reported separately.

## Verification

From `server/` after each slice:

```powershell
go build ./...
go vet ./...
go test ./...
golangci-lint run
```

From the repo root after the final slice:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\check.ps1
```

## Risks / non-goals

- **Stream refactor:** the three loops look alike but differ in event kinds and
  error swallowing. The helper must not centralize policy; only stitching.
- **Lore rendering:** byte-identical output is required for prompt-cache
  identity and golden fixtures. Any intended formatting change is a separate
  behavior slice.
- **Party fallback:** applying the stale-id fallback to the universe phase is a
  small behavior change; call it out in the slice commit and test it.
- **Pool identity:** `PoolKey` stays separate from `CacheIdentity`; the
  lowercased account and provider selector are deliberate.
- **Not in scope:** per-image sampling routes (`B-212` settled the request
  shape), retry policy changes, provider parser unification, and the Scroll
  budget/compressor work (`D-145`).

## Open questions

1. Universe party phase: apply the shared chat fallback when its configured
   connection is stale, or preserve the current hard failure? Recommended:
   apply it, since the party chain already promises the fallback.
2. Does `api.IsLocalHost` need to accept a full URL, or should callers pass a
   parsed hostname? Recommended: accept a host/hostname only; chat parses once.
3. Is P9 (`R-211`) wanted in this pass, or deferred until an image behavior
   change touches both surfaces?
