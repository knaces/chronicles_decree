# Scroll settings and connection UI (D-162)

> **Status:** archived 2026-12-03. Landed/superseded record: frozen history,
> not current behavior. Any `Remaining`, `Open questions`, `Gaps`, unchecked
> box, or deferred list below is closed or carried in [PLAN.md](../../plans/PLAN.md);
> never read it as pending work.

Status: Landed 2026-12-03. Frozen record; see the banner above. Owners: `server/src/api/`, `server/src/scroll/`, `server/src/compressor/`, `server/src/defaults/`, `server/src/space/`, `server/src/httpapi/`, `webui/app/src/components/settings/`, `webui/app/src/state/`, `docs/subsystems/`.

## Goal

- Make the Scroll budget a connection-owned setting: Simple shows only the max context window, Advanced exposes the allocation split, protected blocks, rebuild cadence, and cache lifecycle.
- Keep profile-wide values profile-wide: lore budget and turn grouping.
- Move the compression profile out of Settings -> Scroll and into Settings -> Compression, using three simple profiles (Light/Balanced/Strong) with Off as the master disable and Custom as the combo's free-text arm.
- Remove the Settings -> Scroll preview; the chat Context inspector is the single live preview.
- Turn "Party specialization" into a bounded, self-explanatory section that names its three runtime conditions and never reads as a generic connection toggle.
- Keep `prompting-scroll.md` discoverable through normal docs pathing without relaxing the 80-line rule.

## Locked decisions

- Full move to connection ownership: `ConnectionConfig.scroll` owns budget and cache lifecycle; `user.config.scroll` keeps only `turn_grouping`, `party_turn_grouping`, and the lore budget.
- Party section uses a dedicated `fieldset` plus a profile-role hint; it is not hidden because per-chat connection overrides can make it relevant outside the profile default.
- Compression profile is owned by `user.config.compressor`; `scroll.budget.compression` is removed.
- Settings -> Scroll keeps lore and grouping only.
- `POST /scroll/preview` and its UI are removed; the chat Context inspector remains the live budget surface.
- No new UI primitive: use native `fieldset`/`legend`, existing `ui-field`, `ui-help`, `ui-toggle`, `ui-picker`, and the shared form styles.

## Current state

| Concern | Current owner | Problem |
|---|---|---|
| Scroll budget and cache | `user.config.scroll` via `scroll.Manager.scrollSettings` (`server/src/scroll/refs.go:51`) | One global budget/cache for every connection; the editor reads as global even when the setting is connection-shaped. |
| Settings -> Scroll | `webui/app/src/components/settings/settings-scroll.ts` | Mixes mode, compression, rebuild cadence, preview, grouping, and cache TTL in one page. |
| Compression profile | `defaults.Budget.Compression` overlaid by `compressor.ApplyScrollLevel` (`server/src/compressor/config.go:186`) | Compression setting lives in Scroll; Settings -> Compression only shows a fallback rate and points back to Scroll. |
| Party specialization | `connection-form-views.ts:805-825`, payload in `state/connection-forms.ts:138-145` | Sits after "advanced chat JSON", uses `h4` rather than a fieldset, calls the min window a lower bound, and omits the runtime conditions. |
| Preview | `settings-scroll.ts:462-485`, `POST /scroll/preview` (`server/src/httpapi/httpapi.go:132`) | Duplicates the chat Context inspector and forces the server planner into the editor. |
| Docs findability | `docs/ARCHITECTURE.md:75`, `docs/subsystems/prompting.md:10` | The page is linked, but `configuration-owners.md` and `ui.md` do not name it; the index label is only "scroll". |

## Target UI

### Settings -> Scroll (profile-wide)

```text
+--------------------------------------------------------------+
| Scroll defaults                                              |
|   Lore budget (profile-wide)                                 |
|     token ceiling [    ]   percent of MCW [  ]               |
|     transient share [  ]   append cap [    ]                 |
|     append share [  ]      allow overage [ off ]             |
|   Grouping (profile-wide)                                    |
|     turn grouping [ full round ]                             |
|     party turn grouping [ party rows ]                       |
|   Budget, rebuild cadence, and cache lifecycle are per       |
|   connection: Generation -> Connections -> Scroll.           |
|   [open connections]                                         |
+--------------------------------------------------------------+
| [save] [reset lore & grouping]  status                       |
+--------------------------------------------------------------+
```

- Remove `Mode`, `Preset`, `Compression`, `Rebuild turns`, `History allocation`, `Advanced shares`, `Preview`, and `Grouping and cache` (cache part) from this page.
- Keep the lore fields and the two grouping selects.
- Add one `open-generation-pane` button with detail `"connections"`; reuse the event path in `settings.ts`.
- `reset` uses the `scroll` seed unit with `["lore", "turn_grouping", "party_turn_grouping"]`.

### Connection editor -> Scroll

```text
+--------------------------------------------------------------+
| Scroll                                                       |
|   Mode [ Simple v ]                                          |
|   Simple: Max context window [ 48000 ]                       |
|           Uses the shipped formula for the rest.             |
|   Advanced:                                                  |
|     Available-token split (AT)                               |
|       Reserved append headroom (R) [ 15 ] %                  |
|       Verbatim history (V)         [ 55 ] %                  |
|       Compressed history (C)       [ 20 ] %                  |
|       Summary (S)                  remainder                 |
|     [details] Protected blocks                               |
|       current turn tokens [ 0 ]  or percent [ 5 ]            |
|       recent rounds [ 4 ]                                    |
|     [details] Formula scale                                  |
|       ramp min [ 8192 ]  ramp max [ 65536 ]                  |
|       preset [ balanced v ]  rebuild turns [ 0 = auto ]      |
|     [details] Cache lifecycle                                |
|       idle TTL [ 86400 ]  death TTL [ 604800 ]               |
|       prompt cache key [ auto v ]                            |
|       previous response id [ auto v ]                        |
|   [reset to shipped]                                         |
+--------------------------------------------------------------+
```

- Render the Scroll fieldset only for `chat`/`multimodal` connections, not `image_textgen` (the textgen stage does not use the chat Scroll).
- Simple mode renders only `Max context window`, bound to `ChatOptions.context_size` (the existing MCW owner). Hide the same field in `chat-options-editor` for this form so there is one control.
- Advanced renders the four AT percentages first. `Summary` is read-only: `S = AT - R - V - C`; if R+V+C exceeds 100, show the existing clamp warning.
- `AT` is explained once: `AT = MCW - INSTRUCT - current turn - recent rounds - lore`.
- `Rebuild turns` is Advanced-only; `0 = auto (AutoRebuildTurns(MCW))`. Simple never shows it.
- Cache lifecycle is Advanced-only and collapsed by default.
- `reset to shipped` clears `config.scroll` (absence means shipped defaults) instead of copying defaults into the row.
- Do not add a preview/bar here; the chat Context inspector remains the live preview.

### Connection editor -> Party short payload

```text
+--------------------------------------------------------------+
| Party short payload                                          |
|   [ ] Force short party payload (specialization)             |
|   Profile role: normal chat                                  |
|   Only applies when:                                         |
|     - this connection is the chat/universe connection;       |
|     - party calls use this connection (no separate party     |
|       connection); and                                       |
|     - party configuration is forced specialization (this     |
|       switch) instead of the default piggyback mode.         |
|   min window [ 24000 ]  max window [ 48000 ]                 |
|   Enabling this on the scene connection deliberately breaks  |
|   provider cache reuse for party calls. A separate party     |
|   connection already uses the short format.                  |
+--------------------------------------------------------------+
```

- Use a real `fieldset` with `legend`, not an `h4` inside `.options`.
- Render it only for `chat`/`multimodal`; `image_textgen` is not a party connection.
- Place it after Chat options and before Scroll, never after the advanced JSON editors.
- `min window` help: fallback floor only when the connection has no context size; it never raises the cap.
- `max window` help: short-payload ceiling; `0` uses the connection context size.
- Disable both window inputs when the checkbox is off.
- Role hint uses `assignedDefaultRoles(c, _profileDefaults)`; show `normal chat`, `party text`, `universe reaction`, etc. If none, show "No profile role; a chat can still select this connection."
- Keep the per-chat caveat: the profile role is a hint, not a guarantee.
- The same flag also forces the universe-reaction short format when that reaction uses this connection (`chat/universe_prompt.go:70-71`); say "party and universe-reaction short payloads" in the hint rather than implying party only.

### Settings -> Compression

```text
+--------------------------------------------------------------+
| Compression                                                  |
|   [x] enabled (browser worker)                               |
|   Profile [ Balanced (keep 65%) v ]                          |
|     Light (80%) | Balanced (65%) | Strong (50%) | Custom      |
|   Custom keep rate [ 0.65 ]  (only for Custom)               |
|   Keep newest N turns raw [ 8 ]                              |
|   Minimum characters [ 80 ]                                  |
|   Chunk size [ 256 ]  Chunk overlap [ 20 ]                   |
|   Browser model [ ... ]  Quantization [ ... ]                |
|   Server-side compression ...                                |
+--------------------------------------------------------------+
```

- Use `ui-picker` with create mode (the existing combo) or a native select plus a numeric custom field; do not add a new combo component.
- `profile` is the primary control; `rate` is only the Custom value. The three simple profiles are Light/Balanced/Strong; Custom is the combo's free-text arm.
- `Off` remains the master disable (keep rate 0) and zeroes the budget C share; it replaces the old `scroll.budget.compression = off` behavior. The browser `enabled` checkbox stays as the worker switch, but `Off` is the profile-level off.
- Remove the "The Scroll compression level ..." note and the `ApplyScrollLevel` path.

## Data model

### Shipped defaults

`defaults/configs/scroll.json` becomes:

```json
{
  "connection": {
    "scroll": {
      "budget": {
        "mode": "simple",
        "preset": "balanced",
        "rebuild_turns": 0,
        "current_turn_tokens": 0,
        "current_turn_percent": 5,
        "recent_rounds": 4,
        "shares": {},
        "ramp_min": 8192,
        "ramp_max": 65536
      },
      "cache": {
        "ttl_secs": 86400,
        "death_secs": 604800,
        "previous_response_id": "auto",
        "prompt_cache_key": "auto"
      }
    }
  },
  "user": {
    "scroll": {
      "turn_grouping": "full_round",
      "party_turn_grouping": "party_rows",
      "lore": {
        "tokens": 0,
        "percent": 25,
        "transient_percent": 40,
        "append_tokens": 0,
        "append_percent": 10,
        "allow_overage": false
      }
    }
  }
}
```

- `defaults.Defaults` gains `Connection ConnectionDefaults` (with `Scroll ConnectionScroll`); `defaults.User.Scroll` loses `Budget`/`Cache` and keeps grouping plus `LoreBudget`.
- `defaults.ConnectionScroll` contains `Budget ConnectionBudget` and `Cache ScrollCache`.
- `defaults.ConnectionBudget` contains mode, preset, rebuild cadence, current-turn reserve, recent rounds, shares, ramp bounds.
- `defaults.LoreBudget` contains the six lore fields.
- `defaults.Budget` stays the planner input and is composed at request time from connection budget + profile lore + compression profile; it is not stored.
- `defaults/configs/app.json` gains `app.compression.profile: "balanced"`; the seed writes it into `user.config.compressor.profile`.

### Connection config

`api.ConnectionConfig` gains:

```go
Scroll *defaults.ConnectionScroll `json:"scroll,omitempty"`
```

- `api.validateConfig` validates the block for chat-capable types: mode/preset values, shares 0..1, ramp min/max, rebuild 0..256, TTLs >= 0, cache modes auto|on|off, min<=max where applicable.
- `api.ResolveConnection` copies `Scroll` to `ResolvedConnection.Scroll`.
- A nil `ConnectionConfig.Scroll` means "use the shipped `connection.scroll` block"; it is not a profile fallback.
- `api.Manager` emits `notify.KindConnections` after create/update/delete so open Scroll engines rebuild.

### Compression config

`CompressorConfig` and `compressor.Config` gain a profile:

```ts
profile: "off" | "light" | "balanced" | "strong" | "custom";
```

- `light = 0.8`, `balanced = 0.65`, `strong = 0.5`, `off = 0`, `custom = rate`.
- `compressor.ProfileFromConfig(config)` resolves the profile with a `balanced` default; a legacy stored `rate` with no profile becomes `custom` so an existing rate is not silently changed.
- `compressor.KeepForProfile(profile, rate)` replaces `KeepForLevel` and `ApplyScrollLevel`.
- `ConfigFromProfile` reads `compressor.profile`; non-custom profiles set the mapped rate, `custom` uses `compressor.rate`. It no longer reads `scroll.budget.compression`.
- `scroll` uses `compressor.ProfileFromConfig` only to set the composite budget's `Compression` field (Off zeroes C). It does not own the rate.
- `GET /profile/effective` reports `compression: { profile, keep_rate }` from the compressor config.

## Precedence and resolution

| Value | Precedence |
|---|---|
| MCW | chat `context.settings.max_tokens` -> connection `ChatOptions.context_size` -> `48000` |
| Budget | connection `config.scroll.budget` -> shipped `connection.scroll.budget` |
| Rebuild cadence | chat `context.settings.rebuild_turns` -> connection `config.scroll.budget.rebuild_turns` -> `AutoRebuildTurns(MCW)` |
| Cache lifecycle | connection `config.scroll.cache` -> shipped `connection.scroll.cache` |
| Lore | profile `user.config.scroll.lore` -> shipped `user.scroll.lore` |
| Grouping | profile `user.config.scroll.turn_grouping` / `.party_turn_grouping` -> shipped `user.scroll.*` |
| Compression | profile `user.config.compressor.profile` / `.rate` -> shipped `app.compression` |

- `scroll.Manager` replaces `scrollSettings(ctx)` with:
  - `profileScroll(ctx)` for grouping and lore;
  - `connectionScroll(ctx, connID)` for budget and cache;
  - `effectiveBudget(ctx, connID)` composing connection budget + profile lore + compression profile.
- `Engine.rebuild` already resolves `rc`; pass `rc.Scroll` into `effectiveBudget` instead of re-reading the profile.
- `Engine.contextWindow` uses `e.connID` to resolve the same settings before the rebuild decision.
- `loreBudget`, `loreTransientCap`, `loreAppendCap`, and `allowLoreOverage` read `profileScroll` only.
- `refreshPromptCache` receives the connection cache settings; `previous_response_id` stays per profile entry and is dropped on any rebuild.
- An unresolved connection uses the shipped `connection.scroll` budget/cache and the existing `unresolved` identity; cache hints stay unreliable until a connection resolves.

## Migration

One-time profile migration, following the `materializeConnectionImageDefaults` pattern in `space/space.go:781`:

1. Read legacy `user.config.scroll.budget` and `user.config.scroll.cache` as `defaults.Budget` / `defaults.ScrollCache`.
2. Replace the legacy `scroll.lore` object with the new lore shape built from the legacy budget lore leaves; fall back to legacy `scroll.lore.max_tokens`/`max_percent`, then to the shipped `user.scroll.lore`.
3. Copy only the connection budget fields (mode, preset, rebuild cadence, current-turn reserve, recent rounds, shares, ramp bounds) plus the cache block into every chat-capable connection whose `config.scroll` is absent; leave existing `config.scroll` untouched and do not copy lore/compression into the connection block.
4. Delete legacy `scroll.budget` and `scroll.cache`.
5. Set `user.config.connection_scroll_materialized = true`; add the marker to the profile-reset keep list in `space/space.go:492`.
6. Map legacy `scroll.budget.compression` to `user.config.compressor.profile`: `high -> strong`, `middle -> balanced`, `low -> light`, `off -> off`; remove the old key.
7. If no legacy budget exists, still remove the keys and mark the migration so a later open does not re-run it.

- Run the migration after `seed.ApplyMissing` and before `profileUserConfig` so the engine and chat see the new lore shape.
- New connections keep `config.scroll` absent and use the shipped `connection.scroll` defaults; `reset to shipped` clears the block.
- Existing profiles keep their old behavior because the global budget is copied to each chat connection once.

## Phases

### Phase 1 - Party short payload section

- [x] Replace the `h4` block in `connection-form-views.ts` with a `fieldset` (extract to `connection-scroll-views.ts` if the form view grows).
- [x] Add `_profileDefaults` to `ConnectionFormHost`; render `assignedDefaultRoles(c, host._profileDefaults)` as a role hint.
- [x] Disable min/max unless enabled; correct the min-window and max-window help text.
- [x] Update `settings-connections.test.ts` and `connection-forms.test.ts`: separate fieldset, role hint, disabled windows, unchanged payload when unchecked.

### Phase 2 - Compression profile ownership

- [x] Add `profile` to `defaults.Compression`, `defaults/configs/app.json`, `seed` compressor unit, `compressor.ConfigFromProfile`, and `webui/app/src/state/compressor.ts`.
- [x] Replace `ApplyScrollLevel`/`KeepForLevel` with `ProfileFromConfig`/`KeepForProfile`; update `compressor_test.go`, `httpapi/compression_preview_test.go`, and `lorebook_routes.go`.
- [x] Add the profile combo and Custom rate to `settings-compression.ts`; use `ui-picker` create mode or a native select + number input.
- [x] Remove the Scroll compression select and `state/scroll.ts` `compressionKeep`; update `state/config.ts` to read `compressor.profile`/`rate` directly.
- [x] Update `GET /profile/effective` `compression` shape and `types-effective.ts`; update `state/config.test.ts`, `state/effective.test.ts`, and `settings-scroll.test.ts` mocks.

### Phase 3 - Connection-owned budget and cache

- [x] Add `defaults.ConnectionScroll`/`ConnectionBudget`/`LoreBudget`; split `defaults.Scroll` and `defaults.Budget`; remove the legacy `ScrollLore` shape; update `defaults/merge.go`, `defaults/configs/scroll.json`, `defaults/strict_test.go`, and `docs/generated/defaults.md`.
- [x] Allow the new top-level `connection` group in `defaults/validate.go` (`checkConfigOnly`) and update the `LoadWithOverride` comment in `defaults/load.go`.
- [x] Add `ConnectionConfig.Scroll`, validation, `ResolvedConnection.Scroll`, and `notify.KindConnections`; emit after connection writes and wire `apis.SetNotifier(bus.Publish)` in `space/space.go`.
- [x] Add `api.MaterializeScrollDefaults(ctx, budget, cache)` for the one-time copy; it must update only chat-capable connections with no `config.scroll` and emit one `KindConnections`.
- [x] Refactor `scroll.Manager` to `profileScroll` + `connectionScroll` + `effectiveBudget`; update `rebuild.go`, `engine.go`, `refs.go`, `budget.go`, and `payload.go`. Add `scroll.Manager.SetConnectionDefaults(m.defaults.Connection.Scroll)` in `space/space.go`.
- [x] Add `space.materializeConnectionScroll` and the reset keep marker.
- [x] Add `state/connection-scroll.ts` normalization/payload helpers and `_scrollDraft`/`_scrollInclude` state in `settings-connections.ts`.
- [x] Add `connection_scroll` to `GET /profile/effective` (from `Deps.Defaults.Connection.Scroll`) and `types-effective.ts`; use it for new-connection prefill and reset-to-shipped.
- [x] Render the Simple/Advanced connection fieldset; hide the duplicated context-size row in `chat-options-editor` for this form.
- [x] Split `ScrollSettings` in `api/types-settings.ts` into profile scroll (grouping/lore) and connection scroll (budget/cache); update `Defaults`, `EffectiveConfig`, and `connectionPayload` types.
- [x] Update `connectionPayload` and `connection-forms.test.ts`; update `settings-connections.test.ts` for Simple/Advanced, cache fields, reset, and omitted-untouched behavior.
- [x] Update `seed` scroll unit, `httpapi/seed_routes.go` effective shape, `httpapi/defaults_routes_test.go`, and `space_test.go` migration/reset tests.
- [x] Update Scroll engine tests: connection budget, connection cache TTL, profile lore/grouping, shipped fallback, and connection-change invalidation.

### Phase 4 - Settings -> Scroll cleanup and preview removal

- [x] Reduce `settings-scroll.ts` to lore + grouping + open-connections hint + reset.
- [x] Remove `POST /scroll/preview`, `scroll.PreviewBudget`, the client `api.scroll.preview`, `scroll_routes_test.go`, and the preview timer/seq from the component.
- [x] Update `settings-scroll.test.ts`, `settings-tabs.test.ts`, `state/scroll.test.ts`, and `state/scroll.ts`.
- [x] Remove the `Preview` fieldset and the live `budget-bar` from the Settings page; keep `components/chat/budget-bar.ts` for the Context inspector.
- [x] Update `settings-profile.ts` `scrollSummary` and its "Scroll and cache" fieldset: remove cache TTL rows and point budget/cache to Generation -> Connections -> Scroll; update `settings-profile.test.ts`.
- [x] Update the `context-views.ts` inherit hint: rebuild turns fall back to the connection budget, not the profile budget.

### Phase 5 - Docs and discoverability

- [x] Update `docs/subsystems/configuration-owners.md`: profile scroll owns grouping/lore; connection `scroll.budget`/`scroll.cache` owns budget/cache; `user.config.compressor.profile` owns compression; remove the `state/scroll.ts compressionKeep` failure-mode line.
- [x] Update `docs/subsystems/configuration.md` precedence/deployment-override text: overrides may set `connection.*` as well as `app.*` and `user.scroll.*`; update the matching `server/src/defaults/AGENTS.md` tripwire.
- [x] Update `docs/subsystems/prompting-scroll.md`: precedence, connection ownership, cache invalidation, compression profile, and removed preview endpoint.
- [x] Keep the `0` sentinels explicit in `configuration-owners.md`: `rebuild_turns: 0` is auto on the connection budget, and blank `party_specialized` windows stay unset.
- [x] Update `docs/subsystems/providers.md` (connection config owns scroll) and `docs/subsystems/ui.md` (Settings -> Scroll vs Connections vs Compression); update `server/src/scroll/AGENTS.md` to name `notify.KindConnections` invalidation.
- [x] Change the `docs/ARCHITECTURE.md` index label from `scroll` to `scroll budget/cache`; keep the existing link and add `KindConnections` to the invalidation list.
- [x] Add direct links to `prompting-scroll.md` from the `configuration-owners.md` scroll rows and the `ui.md` Settings row.
- [x] Regenerate `docs/generated/defaults.md`, `routes.md`, `api-requests.md`, `tests.md`, and `ui-components.md` with `scripts/docs.ps1`.

### Phase 6 - Verification

- [x] `cd server; go build ./...; go vet ./...; go test ./...`
- [x] Targeted Go tests: `go test ./src/api ./src/scroll ./src/compressor ./src/space ./src/httpapi ./src/defaults`
- [x] `cd webui; cmd /c npm test`
- [x] `npx tsc --noEmit`
- [x] `cmd /c npm run build`
- [x] Manual: 390x844, 768x1024, 1024x768, 1280x800, 1440x900; no page-level overflow; connection editor header/footer stay fixed; Simple/Advanced toggles without losing draft values; party fieldset is visibly separate; Settings -> Scroll has no budget/cache/preview controls.

## Test matrix

| Area | Test |
|---|---|
| Connection payload | `state/connection-forms.test.ts`: scroll block present when edited/stored, absent when untouched, cleared by reset; party payload unchanged. |
| Connection form | `settings-connections.test.ts`: party fieldset, role hint, disabled windows, Simple/Advanced conditional fields, cache details, reset to shipped. |
| Profile Scroll | `settings-scroll.test.ts`: lore/grouping save, no budget/cache/preview, reset seed fields, open-connections event. |
| Profile summary | `settings-profile.test.ts`: no cache TTL rows; budget/cache pointer to Connections; grouping/lore still shown. |
| Compression | `settings-compression.test.ts` (new or extended): profile combo, custom rate, Off disables, save writes `compressor.profile`. |
| Scroll state | `state/scroll.test.ts`: profile scroll normalization only; budget/cache moved to `state/connection-scroll.test.ts`. |
| API validation | `server/src/api/manager_test.go`: scroll validation, resolve copy, defaults fallback. |
| Scroll engine | `server/src/scroll/*_test.go`: connection budget/cache, profile lore/grouping, fallback, invalidation. |
| Migration | `server/src/space/space_test.go`: legacy budget/cache copied once, marker kept on reset, new connections use shipped defaults. |
| Seeds | `server/src/seed/seed_test.go`: scroll unit has no budget/cache; compressor unit has profile. |
| Docs | `scripts/docs.ps1` and generated docs diff. |

## Risks and notes

- The migration copies the old global budget into every chat connection. That preserves behavior but duplicates the block; a connection that already has `config.scroll` keeps its own value. There is no profile fallback by design.
- Connection scroll settings are not part of `api.CacheKey`; editing them invalidates open engines through `notify.KindConnections` but does not split provider cache identity. Two connections that share a `CacheKey` share one engine slot; `engineFor` rebuilds it when the connection row changes, so they cannot keep separate connection-owned budgets simultaneously.
- `min_window` is a fallback floor, not a lower bound on the short payload. The UI copy must not repeat the old "lower bound" wording.
- Removing `POST /scroll/preview` is a pre-1.0 breaking change; the only known consumer is `settings-scroll.ts`.
- Compression profile names change from High/Middle/Low to Light/Balanced/Strong; migration maps the old values. If the old names are preferred, keep the mapping but keep the control in Compression.
- The 80-line doc cap is not why `prompting-scroll.md` was split: it is 62 lines, `prompting.md` is 63, and `ARCHITECTURE.md` is 59. The split is domain-driven (order/payload vs budget/cache). Add cross-links rather than relaxing the cap.
- If `prompting-scroll.md` grows past 80 lines after connection ownership, split cache lifecycle into `prompting-cache.md` only when it has a distinct owner and two consumers; do not split by size alone.

## Docs path check

Current path:

```text
docs/ARCHITECTURE.md
  -> Subsystem index: prompting.md (+ scroll, lore)
    -> prompting.md Scope: prompting-scroll.md
      -> prompting-scroll.md
```

The page is reachable, but the path is indirect. The fix is cross-linking, not a new page:

- `docs/ARCHITECTURE.md:75` label `scroll` -> `scroll budget/cache`.
- `docs/subsystems/configuration-owners.md` scroll rows link to `prompting-scroll.md`.
- `docs/subsystems/ui.md` Settings ownership row links to `prompting-scroll.md` and names Settings -> Scroll vs Connections vs Compression.
- `docs/subsystems/providers.md` connection config row links to `prompting-scroll.md`.

## Rollback

- Phase 1 is UI-only and can be reverted independently.
- Phase 2 can keep the old `scroll.budget.compression` reader for one release if the profile control is not ready; do not keep both writers.
- Phase 3 migration is one-way. Keep the legacy keys until the migration marker is set, then delete them; a backup/restore remains the rollback path.
- Phase 4 removes the preview endpoint; restore the route and component only if a non-chat consumer appears.
