# Guided

## Status

current

## Scope

LLM-assisted card authoring: universe shell, scenario, greeting, and character drafts, their templates and schemas, guide overrides, prompt composition, JSON validation, and the dual-panel wizard plus standalone step contract.
The saved library contracts are [libraries.md](libraries.md); prompt assembly for chat is [prompting.md](prompting.md).

## Owners

`guided` (kinds, prompt builders, parsers, template catalog), `texttemplate` (template rendering).

## Overview

One guided request produces one artifact; the server keeps no guided session state, and the wizard keeps independent requests in `GuidedDraftStore` with statuses beside the assembled card and a review save.
Templates are text documents split into system and user messages; the JSON output schema is a separate field.
The universe scope is the shell only; cast, lore, scenarios, and greetings belong to later requests.

## Precedence

Effective guide: shipped `user.guided.<scope>` seed -> stored `user.config.guided.<scope>` value (blank leaf inherits) -> per-run request `template`/`schema`.
Render: `{{NAME}}` substitutes once, `{{IF FLAG:text}}` includes text when the flag is true, and exactly one `{{IF UR:...}}` splits system from user and carries the brief.
Runtime macros (`{{user}}`, `{{self}}`, `{{party}}`, `{{universe}}`, `{{allparty}}`, `{{allnotuser}}`, `{{firstnotuser}}`, `{{image_model}}`) pass through literally; any other unresolved tag fails.
Scenario source: the client applies the lore/cast toggles and samples up to three examples; the server formats exactly what it receives, so preview and generation cannot drift.
Output caps: the selected connection's `params.chat` through `api.ChatOptions`; no scope-specific reserve exists, and the fit guard uses the same `context_size` and `OutputCap`.
Steps: universe -> scenarios (optional) -> greetings (optional) -> review; G.Add is scenario -> greetings (optional); G.Greetings is the greeting step alone.

## Ownership

| Concern | Owner | Contract |
|---|---|---|
| Kind parsing | `guided.ParseKind` | universe, character, scenario, greeting only |
| Template render | `guided.render` / `texttemplate.Render` | variables, flags, split, passthrough |
| Universe draft | `guided.Build` / `guided.Parse` | shell only; later-step data dropped |
| Scenario draft | `guided.BuildScenario` / `ParseScenario` | greeting-free; collision-checked |
| Greeting draft | `guided.BuildGreeting` / `ParseGreetings` | only `first_messages` producer |
| Character draft | `guided.buildLegacy` / `character.ParseSheet` | one-shot legacy dialog |
| Guide catalog | `guided.Documentation` | variables, flags, macros for the editor |
| Profile override | `user.PatchGuided` / `seed.ReimportFields` | atomic per-scope template/schema; reset writes shipped leaves |
| Wizard state | `guided-wizard` / `GuidedDraftStore` (Lit); `guided/store.ts` (React) | in-memory requests; dual panel; no server state; the React store is keyed by `guidedSessionKey(hostSurfaceId, hostEntityKey, kind)` and clears only on host save (inserted results) or reset |
| Standalone forms | `guided-scenario-form` / `guided-greeting-form` | stepper wrappers over the shared step bodies |

## Invariants

- The kind set is closed; there is no guided lorebook scope or template.
- A request embeds one artifact; parallel scenario generation is several independent requests, not a batch response.
- The universe parser clears scenarios, cast, lorebook, regex, and images before validation, so a stray field cannot reject the shell.
- The scenario parser always drops `first_messages`; the greeting step is the only producer.
- `ParseScenario` accepts one object or a one-item `{"scenarios":[...]}` envelope; zero or multiple scenarios fail.
- `taken_names` checks collisions with every current instruction, post instruction, and scenario; it never enters the prompt.
- `ParseGreetings` accepts `first_messages`, `greetings`, or a bare array, trims duplicates, and caps the set at six.
- Character generation keeps the original system + schema / user split and is never chained from a universe.
- Preview and generation call the same builder and tokenizer; preview performs no provider call.
- The connection owns the completion cap; guided adds no fixed token reserve and clamps no sampling value.
- Template substitution is single-pass; a value introduced by substitution is never re-expanded.
- Missing template or schema -> not configured; an unresolved template tag or missing split -> validation error.
- A blank profile field inherits the seeded value; reset rewrites that scope's template/schema leaves from the seed.
- A shipped seed update never overwrites a profile guide; reset is explicit.
- Wizard and dialog state live only in the browser; the review panel saves the universe, and closing before save discards drafts; the React guided store survives a window close or host unmount and never cancels a running request. A host binding is looked up by `hostSurfaceId#hostEntityKey`, so a changed host disables Finish instead of applying to a stale draft; guided-origin marks are session-only and clear on the host's Save/Discard.
- The React guided window is one P2 window per `guided:<kind>:<hostEntityKey>` with a stepper; `guided/open.ts` owns the launcher and binds the document's app-level window manager/tab registry, `guided/window.tsx` is the body only, `surfaces/bodies/guided.tsx` resolves the retained request by key, and `transfers: []` leaves Close as its only menu entry; the window `X` keeps the session, and Finish inserts through the binding with zero server writes.
- Scenario and greeting requests are independent; accepting a completed draft never waits for or cancels another request.

## Interface

- `GET /guided`, `PUT`/`DELETE /guided/{kind}`, `POST /guided/card`, `POST /guided/preview`.
- `guided.Kind` / `ParseKind`, `Build` / `BuildScenario` / `BuildGreeting`, `Parse` / `ParseScenario` / `ParseGreetings`, `Documentation`.
- `texttemplate.Render`; `user.PatchGuided` / `ClearGuided`; `seed.ReimportFields`; `defaults.GuidedPrompt` / `GuidedDefaults`.
- UI: `guided-wizard`, `GuidedDraftStore`, `guided-scenario-form`, `guided-greeting-form`, `guided-universe-step`, `guided-scenario-step`, `guided-greeting-step`, `guided-step-base`, `ui-stepper`; React `guided/types.ts` (`guidedSessionKey`), `guided/store.ts` (`createGuidedStore`), `guided/engine/{sources,validate,preview}.ts`, `guided/hosts.ts` (`registerGuidedHost`, `guidedHostFor`, `guidedHostKeys`), `guided/origin.ts` (`markGuided`, `clearGuided`, `guidedMarks`, `useGuidedMark`), `guided/open.ts` (`openGuided`, `bindGuidedWindowHost`, `guidedTabId`, `guidedRequestFor`, `guidedLauncherAvailable`, `closeGuided`), `guided/window.tsx` (`GuidedWindow` body only), `surfaces/bodies/guided.tsx` (the `guided` surface adapter), `guided/split-layout.tsx` (`guidedLayoutFor`, `useContainerWidth`, `GuidedSplit`), `guided/inputs-pane.tsx`, `guided/kinds/*.tsx`, `guided/request-log.tsx`, `guided/request-card.tsx` (`guidedResultEdit`, `setGuidedResultEdit`).
- `GET /guided` returns the effective scopes plus the `Catalog`; `POST /guided/preview` returns token counts per message and the connection's `context_size`/`output_cap`.

## Failure modes

- No chat connection -> `400` `not_configured`; a non-chat connection -> `400` validation; a payload with no room for the configured output cap -> `400` naming payload tokens, context size, and cap.
- A provider failure -> `502` with the upstream code; a truncated or malformed reply -> `422` `guided_invalid` with a truncated raw tail.
- Empty input, empty name, duplicate scenario name, or no greetings -> validation error; no partial card is returned.
- Missing guide template or schema -> `not_configured`; a missing scope reference (scenario or greeting source) -> validation error.
- Closing or cancelling before the review save discards drafts; the review save uses `PUT /universes/{name}` with overwrite or a renamed target.
