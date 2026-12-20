# Phase 1 - reference data, policy engine, config fields

Status: [ ] pending. No runtime/keeper in this phase; exit is pure policy/config + contracts/mocks green.
Depends on: none.

## Purpose and exit

Provide an authoritative, data-driven cache-cost policy: typed provider cache pricing from the existing modelinfo catalog, a shipped provider-cache behavior reference catalog, user-overridable cache keepalive/billing config, and a pure decision engine. No provider names or prices in Go. Exit: build/vet + targeted tests green; docsgen + both UI contract/mock parity checks green.

## Scope

- `server/internal/modelinfo` typed pricing extraction and lookup path.
- New pure `server/internal/cachekeep` package (types, validation, matcher/affinity, pricing merge, decision/economics, result interpretation).
- New `server/defaults/configs/cache.jsonc` reference catalog + defaults registration.
- Extend `scroll.ScrollCacheConfig` / `defaults/configs/scroll.jsonc` / connection strict scroll decode / profile fallback resolution with `billing_mode`, `keepalive`, `override`.
- Contract/mock/versioned assertions in both UI projects; no UI form controls here (Phase 4).

## Detailed design

### modelinfo pricing

- `Entry` gains optional/pointer typed fields extracted from cached LiteLLM `Raw` (presence-aware; absent/zero stays unknown, never fabricated): `input_cost_per_token`, `output_cost_per_token`, `cache_read_input_token_cost`, `cache_creation_input_token_cost`, `supports_prompt_caching` (parse known keys; keep full `Raw` intact). Keep `Lookup` precedence (`provider/model`, `model`, base before `:`, `provider/base`); add lookup using a caller-supplied provider hint slug (reference profile `catalog_providers`) in addition to protocol, so `deepseek/...` rows can match when protocol is generic `openai`.
- Bump `cacheVersion` if persisted entry shape changes; derive typed fields on load/refresh; failed refresh keeps prior cache. No new network source; no hardcoded pricing.
- Tests: extraction present/absent/zero/malformed/string numbers; cache reload with typed fields; provider-hint lookup and existing precedence; failed refresh preserves cache.

### Reference behavior catalog (`cache`)

- New shipped file `server/defaults/configs/cache.jsonc`: `{id:"cache", version:"1", scope:"reference", schema, values}` registered in `defaults.catalogSpecs` with strict schema + per-catalog validation (same strict load behavior: invalid/unknown fields fail startup). Exposed via `/defaults` and docsgen automatically; update catalog/unit enumeration tests, synthetic fixture writers, both UI `mock-smoke` config ID assertions (`app,profile,scroll,cache`), `server/docs/defaults-seed.md` + `configuration.md` catalog lists.
- Matcher profile shape (ordered; first match wins; profile can select `catalog_providers` for modelinfo pricing):
  - `id`, `match {protocols?, host_patterns?, model_patterns?, routing_providers?}` (globs matched against normalized protocol, base-URL host/path, model slug, provider routing allow/order facts).
  - `mechanism`: `auto-prefix | disk-prefix | prompt-cache-key | response-chain | none` (`explicit-breakpoint` reserved future, no execution path).
  - `bands`: ordered `{from_secs, until_secs?, action}` where action is `none | probe | refresh | compact`; validation: non-negative, non-overlapping, non-reversed, last may be open-ended; gaps resolve `none`; missing band beyond last resolves `none`.
  - `capabilities {probe, refresh, probe_max_tokens (default 2000), usage_hit_signal (normalized cache-read usage), requires_prompt_cache_key}`.
  - `block_tokens` informational (e.g., 64 for disk-prefix tail-eviction caveat); `economics` defaults: `min_refresh_discount`, `max_refresh_write_multiplier`, `max_warm_cost_ratio`, `max_probe_cost_ratio`, `max_probe_tokens`, `min_interval_secs`, `miss_cooldown_secs`, `max_calls_per_hour`.
- Precedence: connection `override.profile` -> profile fallback override -> first reference match (catalog order) -> catalog fallback (`generic-memory`). Unknown/no match behaves as fallback; no provider-name parsing in Go beyond generic matcher data.
- Seed profiles (data, tunable; encode user guidance):
  - `generic-memory` (fallback): `auto-prefix`; bands `none` 0-240s, `probe` 240-480s, `compact` 480s+; `refresh=false`, `probe=true` (requires usage signal).
  - `deepseek-disk` (`api.deepseek.com`/`deepseek*`; `catalog_providers:["deepseek"]`): `disk-prefix`, block 64; `none` 0-3600s, `probe` 3600-86400s, `compact` 86400s+; no `refresh`; probe base-prefix capped 1k-2k; high hit discount/no write penalty from pricing.
  - `mimo-hybrid` (`*mimo*`): `auto-prefix`/`prompt-cache-key`; `none` 0-240s, `refresh` 240-900s, `probe` 900s+ (probe miss -> compact); `probe+refresh` capabilities; refresh only when economics gate passes; zero/low write penalty assumption.
  - Subscription/credit plans are handled by `billing_mode`, not a provider profile; generic fallback stays fail-closed when capabilities/pricing unknown.

### Config fields (`scroll.connection.cache`)

- Extend `scroll.ScrollCacheConfig` semantics (scroll carries the strict config shape; `cachekeep` interprets it, scroll itself ignores new fields):
  - `billing_mode`: `"payg" | "subscription"` default `"payg"` (subscription = credit/quota plan bills cached tokens as full input -> probe/refresh disallowed; warm-band actions resolve to `compact`).
  - `keepalive`: `"auto" | "off"` default `"auto"` (off = no probe/refresh/compact-call actions; no provider spend).
  - `override`: optional strict object `{profile?, bands?, capabilities?, pricing? {input_cost_per_token?, output_cost_per_token?, cache_read_input_cost_per_token?, cache_creation_input_cost_per_token?}, economics? {min_refresh_discount?, max_refresh_write_multiplier?, max_warm_cost_ratio?, max_probe_cost_ratio?, min_interval_secs?, miss_cooldown_secs?, max_calls_per_hour?}}`.
  - Keep existing `ttl_secs`, `death_secs`, `previous_response_id`, `prompt_cache_key` unchanged.
- Update `defaults/configs/scroll.jsonc` strict schema/defaults (seed `billing_mode:"payg"`, `keepalive:"auto"`, `override` absent/empty) and bump catalog/schema version (pre-1.0 fail loud); update `provider/scroll_adapter.go` strict decode, profile fallback resolver, tests; update pinned default/version assertions (`defaults_test.go`, `httpapi/profile_test.go`, `space/remediation_test.go`, `provider/scroll_adapter_test.go`, preview/helpers tests) and both UI `mock-contract.mjs` scroll cache key validation + mock-smoke profile/scroll version assertions.
- Profile fallback + connection whole-block replacement behavior stays as today: non-empty connection `scroll` replaces fallback block; connection row id/sampling/limits/scroll never split cache identity.
- Regenerate `docs/generated/*`, both UI `src/contracts/wire.generated.ts` + route tables (no new route yet); fix `gen-contracts.mjs` alias maps if new scalar types surface.

### Policy resolution and decision engine

- `cachekeep` types: `Profile`, `Matcher`, `Band`, `Action` (`none`, `probe`, `refresh`, `compact`), `Capabilities`, `Pricing`, `Economics`, `Config`, `Override`, `Decision {action, reason, blocks/limits/caps, diagnostics}`; `Resolve(input{descriptor, modelinfoEntry?, config, override}) -> Policy`; `Decide(input{now, idleSecs, entryState, activeIntent, billingMode, keepalive, policy, tokens{base,prefix}, capabilities, cooldowns/caps}) -> Decision`.
- Billing transform: `billing_mode=subscription` forces any `probe`/`refresh` decision to `compact`; `keepalive=off` forces `none`.
- Economics gate (deterministic, pure):
  - `discount = 1 - cache_read/input`; unknown/missing input or cache_read (or non-positive) denies `probe`/`refresh`.
  - `refresh` allowed iff `discount >= min_refresh_discount`, write multiplier (`cache_creation/input` or 0 when no cache-creation price) `<= max_refresh_write_multiplier`, `prefixTokens <= limits`, estimated refresh cost `<= max_warm_cost_ratio * missSavings` where `missSavings = prefixTokens * (input + cache_creation - cache_read)` (plus tiny output token cost if desired); denied refresh falls back to probe if capable/affordable else none.
  - `probe` allowed iff probe-capable, `baseTokens <= probe_max_tokens`, pricing known, probe cost (`baseTokens * input` worst-case or `cache_read` if hit estimate; use explicit formula documented in code/test) within `max_probe_cost_ratio`; probe cost check must not assume a hit when idle is uncertain.
- Safety: single-flight per entry/window; `min_interval_secs`; `miss_cooldown_secs` after miss/error; `max_calls_per_hour`; never when live text/job target lock conflict; never concurrent; no retries.
- Result interpretation helper: given normalized usage + profile: hit if cache-read tokens > 0 and signal supported; inconclusive if no cache usage fields; miss otherwise; hit -> `touchWarm`; miss -> `cold + compact`; inconclusive -> no lifecycle change + long cooldown; error -> no retry + short cooldown.
- Tests (table-driven, fake inputs over shipped profiles): DeepSeek `<1h none`, 1-12h probe, `>24h compact`, no refresh; MiMo 240-900 active intent -> refresh when pricing/economics pass, denied refresh falls to probe, 900+ probe, miss -> compact; generic memory bands; `billing_mode=subscription` -> zero probe/refresh (warm bands compact); `keepalive=off` -> none; missing pricing/capabilities fail closed; unknown provider fallback; override precedence (profile/bands/capabilities/pricing/economics); invalid bands/overlap/gaps; caps/cooldown; inconclusive/error handling; assert no provider name string appears in Go decision logic.

## Files and anchors

- `server/internal/modelinfo/modelinfo.go` (+ tests) -- typed pricing, lookup hint, cache version.
- `server/internal/cachekeep/*.go` (types.go, reference.go, policy.go, decision.go, presence later, tests).
- `server/defaults/configs/cache.jsonc` new; `server/internal/defaults/defaults.go` (+ `defaults_test.go`, fixture writers in `seed`, `config`, `space` tests) -- catalog spec/validation/accessors.
- `server/defaults/configs/scroll.jsonc`, `server/internal/scroll/types.go`, `server/internal/scroll/cache.go`, `server/internal/provider/scroll_adapter.go`, `server/internal/space/connection_settings_helpers.go`/`prompt_resolve.go` (+ tests).
- `ui/default` + `ui/nuxtui`: mock-contract scroll validation, mock-smoke assumptions, regenerated contracts.
- Docs: `server/docs/providers.md` (modelinfo pricing), `defaults-seed.md`/`configuration.md` (new catalog + cache fields); full design page lands Phase 3.

## Verification

- `go build ./...`, `go vet ./...`, `go test ./internal/modelinfo ./internal/cachekeep ./internal/defaults ./internal/provider ./internal/scroll ./internal/space`.
- `scripts/docs.ps1`; both UI projects `npm run contracts:gen` + contract check; mock smoke/config assertions.
