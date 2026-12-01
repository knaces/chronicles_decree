# Configuration ownership audit

> **Status:** archived 2026-11-27. Landed/superseded record: frozen history,
> not current behavior. Any `Remaining`, `Open questions`, `Gaps`, unchecked
> box, or deferred list below is closed or carried in [PLAN.md](../../plans/PLAN.md);
> never read it as pending work.

**Status:** Landed 2026-11-24. Frozen record; see the banner above.
**Related:** D-145, [systems.md](../legacy-2026-11/narratives/systems.md), [agent-reference.md](../legacy-2026-11/narratives/agent-reference.md), [PLAN.md](../../plans/PLAN.md).
**Evidence:** guided generation built a fresh `api.ChatOptions` and its own
fixed completion reserve while the selected connection's `params.chat` already
owned the cap, sampling, timeout, and stream flag. The duplicate compiled and
"worked", so nothing pointed at the second owner until a greeting was truncated.

## Seeded findings (2026-11-24)

[The archived source audit](../audits/source-audit-2026-11-24.md)
contains the first candidate `CO-01..CO-29` set from a read-only sweep. Do not re-audit these from
scratch; verify them into the matrix and close them in slices. The highest-value
seeds:

- `CO-05`: `defaults/fallback.go` is a full second copy of shipped prompt text
  and values, applied on every parse; it has already drifted, and an older
  profile snapshot backfills only a hand-listed subset from the shipped file.
- `CO-01` / `CO-03`: add `api.ImageOptionsFromParams`/`rc.ImageOptions()` and
  `ChatOptions.OutputCap()`; remove the `chat`-private image parser and the two
  guided cap derivations.
- `CO-16`: the connection form writes `party_specialized` min/max
  `24000/48000` when blank, overriding the server's "max 0 inherits the
  connection context size" rule.
- `CO-07`/`CO-08`: compression keep `0.65` is re-hardcoded in the lorebook
  preview, while `scroll.lore.compress_rate` is dead; route the preview through
  the effective Scroll level.
- `CO-09`/`CO-10`/`CO-11`: history pull windows, default concurrency, and image
  timeouts each have several unnamed defaults in different layers.
- `CO-19`: `GET /defaults` has two handlers/caches; production serves only the
  app file, while docs disagree (see also B-205/D-206).
- `CO-22..CO-25`: dead config (`IgnoreTypedKeys`, `ImageOptions` reserved
  fields, unused `user.config` domains, flat lorebook matcher fields) can be
  deleted because the software is unreleased.

## Why

This is a behavior-correctness audit, not a style pass. A duplicated setting
means the UI edits one value and a request sends another. Large refactors have
moved values between the API row, connection config, profile, chat, card, and
shipped defaults; code that still remembers the old location, re-parses a
section, computes a client-side guard, or hardcodes a fallback is a second
owner. One already shipped in guided generation. Assume more exist until the
inventory says otherwise.

## Goal

One owner, one parser, one inheritance path for every runtime configuration
value. Deliberate feature overrides remain, but they are named at the call site,
recorded in the owner map, and pinned by tests.

## Non-goals

- No new config framework or registry until the inventory proves one is needed.
- No behavior redesign; consolidate values that already exist.
- No compatibility shims for duplicate stored shapes. The software is
  unreleased, so remove or migrate the old shape in the same slice.

## Starting owner map

| Value family | Owner | Read path | Notes |
|---|---|---|---|
| Provider protocol, base URL/endpoint, auth/secret, headers, absolute concurrency | `api` row (`api.API`, `api.APIConfig`) | `api.Manager.ResolveAPI` → `ResolvedConnection` | Endpoint policy is API-only; connections carry no endpoint data. |
| Connection type, model, tokenizer, provider selector | connection `config` | `ResolveConnection` | Type never lives on the API; model never lives on the API. |
| Chat sampling, completion cap, context size, timeout, stream, request JSON | connection `config.params.chat` (`api.ChatOptions`) | `api.ChatOptionsFromParams` / `ResolvedConnection.ChatOptions()` | Chat, Scroll context reading, and guided now share this parser. |
| Image path, timeout, request JSON | connection `config.params.image` | image settings/drivers | `chat/image_prompt.go` still parses the section directly; candidate. |
| Image prompt/style/size/steps/CFG/focus | image target connection + scenario `image_style` + profile/chat image layers | effective image settings | Legitimately layered; the audit records merge order, not a flattening. |
| Profile defaults and preferences | `user.config.*` | `user.Manager`, `space`, feature managers | Party, universe generation, scroll, compressor, regex, promptbook, image, connections, history, layout, UI, debug. |
| Chat overrides | `universe_settings` + `chatsettings` sparse merge | chat settings/patch | Prompt toggles, promptbook/lorebook refs, context, compressor, image, history, party. |
| Universe and scenario fields | `universe` row/card | `universe.Manager` | Instruction sets, scenarios, regex, lorebook, characters. Never connection data. |
| Shipped prompts and defaults | `defaults/` plus the profile snapshot | `defaults.LoadDir`, `profile_defaults` | Defines are prompt text; configs are settings. |
| Queue and concurrency limits | `user.config.generation`, connection/API caps | job manager and adaptive pools | Some scheduler constants are intentional; annotate them. |
| Storage paths and limits | data-root flags plus media/gallery helpers | `media`, `imageasset`, `fsutil` | No feature-local path builders. |

## What to audit

### A. Server construction sites

- Every non-test `api.ChatOptions{...}` and `api.ImageOptions{...}` literal.
  Each must come from a resolver or be an explicitly named override.
- Every `json.Unmarshal` of `params.chat` or `params.image`; duplicate parsers
  are candidates for a shared parser.
- Every `MaxTokens`, `MaxCompletionTokens`, `ContextSize`, `TimeoutSecs`,
  `Stream`, `Temperature`, `TopP`, `MaxLength`, `num_ctx`, `n_predict`,
  `max_length`, `seed`, `stop`, and `reasoning_*` use; classify each as owner,
  derived value, or intentional override.
- Every generation entry point: normal reply, regenerate, continue, party
  single/grouped, universe reaction, image textgen, chat/entity image, guided
  universe/character/scenario/greeting, connection probe/health, compression,
  and any title/summary helper.
- Sparse merge layers (`chatsettings`, `sparse`, party/image/history settings):
  verify key names and clear semantics match the UI and the reader.
- Defaults and fallbacks (`defaults.EnsureUser`, Scroll budget defaults,
  compressor `KeepForLevel`, image focus defaults, template fallbacks). A
  fallback may apply only when the owner's value is absent.

### B. WebUI computation sites

- Settings forms that edit a value without writing the owning key, or write a
  key no reader consumes.
- TypeScript mirrors of server behavior: `state/chat-options.ts` (ChatOptions
  merge/validation), image settings, Scroll budget, compressor config, model
  catalog. Compare to the Go types and pin with contract fixtures.
- Client-side guards/constants that shadow server values: reserves, context
  percentages, token caps, timeouts, retry counts, queue caps. The guided
  `GUIDED_OUTPUT_RESERVE`/`GUIDED_GREETING_RESERVE` pair was one.
- Caches (`state/connections.ts`, `model-catalog.ts`, `profile.ts`,
  `preference-store.ts`) that hold a stale copy of an option; verify reload and
  broadcast behavior.
- Defaults duplicated in TypeScript (`defaultChatDraft`, image defaults, party
  defaults) versus the shipped defaults; decide which is display-only.

### C. Data and storage

- Duplicate fields across profile/chat/card/connection and the migration
  history; values that used to live elsewhere and now have two sources.
- Stored snapshots (`profile_defaults`, seeded guides, promptbook/regex presets)
  and whether a later shipped-default edit can be observed (D-138/D-143).
- Sparse patches with stale keys, dead keys, or clear semantics no consumer
  reads.
- Derived caches that can override a freshly loaded setting.

## Method

**Phase 0 - Inventory harness (read-only).** Build the owner matrix
(`docs/plans/scoped-configuration.md` C0; now
`docs/subsystems/configuration.md`):
value, owner, producer/UI, storage, parser, consumer(s), tests, and status
(`canonical`, `duplicate`, `second-parser`, `intentional`, `dead`). Record
findings as stable `CO-###` IDs. Add the grep commands used. Do not change
runtime code in this phase.

**Phase 1 - Server path audit.** Trace each generation entry point end to end
and record the exact options source. Find duplicate `params.chat`/
`params.image` parsers and every hardcoded cap/timeout/stream flag. Add
inheritance and absence tests on canonical paths before changing code.

**Phase 2 - UI path audit.** Trace each settings screen/form to the stored key;
find fields that exist only in component state or `localStorage`, or write a
dead key. Compare TS option defaults/validation to Go. Find client-only guards
and replace them with server-returned effective values or remove them.

**Phase 3 - Data audit.** Identify duplicate stored values and dead keys;
decide remove/migrate/keep. Prefer dropping old shapes over compatibility
shims.

**Phase 4 - Consolidation slices.** Ordered by risk: connection option parsers
→ generation entry points → image/textgen → guided/probe/maintenance → UI
mirrors and guards → sparse/default layers. Each slice deletes the duplicate,
routes through the owner, adds the inheritance/absence test, and updates docs.
No slice mixes feature changes with config cleanup.

**Phase 5 - Guardrails.** Keep the canonical map in the scoped-configuration
plan/C0 matrix and reference it from `docs/systems.md`. Consider a grep/test
check that rejects non-test `api.ChatOptions{...}` construction outside the
resolver layer, and a test that every connection-driven entry point uses
`rc.ChatOptions()`/`api.ChatOptionsFromParams`. Keep the AGENTS ownership rule
as the review checklist.

## Known seeds

- Fixed: guided route's fresh `ChatOptions`, `guided.Reserve`, and the WebUI
  fixed reserves; the connection's `params.chat` is now the only cap source.
- Fixed: `chat.reply.chatOptionsFrom` and `scroll.contextSizeOf` duplicated the
  section parser; both use `api.ChatOptionsFromParams` now.
- Candidate: `chat/image_prompt.go` reads `params.image` directly; check for a
  shared `ImageOptionsFromParams`.
- Candidate: WebUI `state/chat-options.ts` independently merges and validates
  `ChatOptions`; compare with the Go type and pin contract cases.
- Candidate: image settings have defaults/patch/effective structs plus
  connection overrides; confirm every field has one path.
- Candidate: `httpapi/connection_probe.go` intentionally sends
  `MaxTokens: 1`/`TimeoutSecs: 20`; classify as an intentional probe override
  and comment it.
- Candidate: profile/chat/default copies of Scroll, compressor, party, history,
  image, and promptbook settings; find values read from two layers.
- Candidate: job queue/concurrency constants versus `user.config.generation`.
- Candidate: TypeScript `defaultChatDraft`/image/party defaults versus shipped
  `defaults/`; ensure the UI does not silently override a stored owner value.

## Deliverables

- The owner matrix and `CO-###` findings, kept current (appendix here; execution
  in `scoped-configuration.md`).
- One consolidation slice per duplicate owner, each with inheritance/absence
  tests.
- A list of intentional overrides with call-site comments and tests.
- Updated `AGENTS.md`/`docs/systems.md` references; D-145 closes when the matrix
  has no unexplained duplicates.
- Optional guard check (grep or test) for forbidden construction sites.

## Acceptance criteria

- Every runtime option has a named owner and exactly one production parser.
- A connection-driven call site cannot silently diverge from
  `params.chat`/`params.image`.
- UI displays and guards use server-returned effective values, not invented
  caps or timeouts.
- A missing owner value stays missing: no hidden fallback overrides it.
- Intentional overrides are few, named, commented, and tested.
- The owner matrix has no unresolved duplicate-owner or second-parser rows.
- `scripts/check.ps1` and live smokes across chat, party, universe, guided, and
  image generation pass.

## Risks and open questions

- **Scope:** this can become a rewrite. Land the read-only inventory first and
  only merge proven duplicates.
- **Intentional overrides** can look like bugs. Require an owner and a comment
  at the call site.
- **Server/UI contract:** should the server expose effective chat/image option
  views so the UI never re-derives them? Likely yes; decide after the inventory.
- **Legitimately layered values** (scenario `image_style`, chat image settings,
  party connection) must record merge order, not be flattened.
- **Typed config registry:** only worth it if the inventory shows repeated
  merge/parse code. Otherwise keep owner-specific resolvers.
- **Generated owner map:** possible from a manifest, but it can drift. Decide
  after the first inventory.

## Sequencing

1. Owner map plus server generation entry-point inventory (read-only).
2. Duplicate parsers and option construction sites; land the first
   consolidation slice.
3. Image/textgen, UI mirrors and guards, sparse/default layers, one slice each.

D-145 is closed (2026-11-25): scoped-configuration C0-C6 completed the matrix,
seeds, and effective-value work. Residual `unverified` CO verdicts stay in
[subsystems/configuration.md](../../subsystems/configuration.md), not as an open plan item.
