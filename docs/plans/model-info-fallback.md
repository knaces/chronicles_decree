# Model metadata fallback chain (D-162) - issue capture

Status: RECORDED ONLY. Exploration pending; no design locked, no phase authorized. Do not implement until a section here is marked authorized from `PLAN.md`.

## Reported issue (2026-12-08)

- Model metadata must fall back when a model is too new to be in the cached LiteLLM file (example: a model released the same day).
- Fallback source 1: `litellm.get_model_info(model)`.
- Fallback source 2: `https://models.dev` as the backup.

## Current state (docs-verified, code unverified)

- The model catalog is a LiteLLM snapshot only: `<data>/cache/litellm-models.json`, 24h TTL, a failed refresh keeps the previous snapshot (`docs/subsystems/providers.md:30`).
- `context_window` from that snapshot seeds the editor default, not a runtime fallback (`docs/subsystems/providers.md:33`).
- An unnumbered deferred item already owns an adjacent slice: fill blank chat connection context sizes from model max or 32768, reject blank at the API, remove the legacy 48000 MCW fallback (`docs/plans/PLAN.md:38`).
- The same fallback fact is already asserted by two present docs (`docs/subsystems/prompting-scroll.md:25`, `docs/subsystems/configuration-owners.md:64`) - extend, do not add a third owner.
- No mention of `models.dev` anywhere under `docs/`.

## Open questions (all unverified)

- What is `litellm.get_model_info` concretely: an in-process Go port, a Python/LiteLLM call through the companion server, a git-raw JSON fetch, or a re-hosted lookup? Owning module unknown.
- Is a "miss" defined as model absent from the snapshot, or snapshot stale/expired, or both? The two need different handling.
- Which fields need fallback: context window, max output tokens, pricing, capability flags (vision/tool use), provider family/name?
- Network policy for models.dev: synchronous lookup on miss vs background refresh into the existing cache; offline and multi-user behaviour; TTL interaction with the existing 24h LiteLLM refresh.
- Storage: merge vendor data into the LiteLLM-shaped cache file, or keep a separate overlay/probe cache?
- Precedence order to lock: snapshot > litellm info > models.dev > hardcoded default, or a different order? Who wins on conflict?
- Does this replace, extend, or ship before `PLAN.md:38`, and must the legacy 48000 MCW removal land in the same change?

## Constraints (captured, not authorized)

- Do not create a third documentation owner for the context-size fallback fact.
- Do not silently change context windows for existing chats; that is `PLAN.md:38`'s decision.
- A metadata lookup failure must degrade to an explicit surfaced default, never a silent wrong number.

## Acceptance sketch (draft)

- A model absent from the cache resolves a usable context window with no manual editing.
- Total source failure yields an explicit, operator-visible default.
- One documented precedence chain, one doc owner.

## Next step (exploration brief)

- `server/src/` model-info/model-catalog resolution, snapshot load/refresh, companion/LiteLLM bridge if any.
- All readers of `context_window` and of the model catalog; exact symbols, cache ownership, error paths.
- Cross-check `PLAN.md:38` scope so the two items are merged or explicitly ordered.
