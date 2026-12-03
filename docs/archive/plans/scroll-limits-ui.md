# Scroll Context size UI (D-162 follow-up)

> **Status:** archived 2026-12-03. Landed/superseded record: frozen history,
> not current behavior. Any `Remaining`, `Open questions`, `Gaps`, unchecked
> box, or deferred list below is closed or carried in [PLAN.md](../../plans/PLAN.md);
> never read it as pending work.

Status: Landed 2026-12-03. Frozen record; see the banner above. Owners: `webui/app/src/components/chat/chat-options-editor.ts`, `webui/app/src/components/settings/`, `webui/app/src/state/`, `server/src/scroll/`, `server/src/api/`, `server/src/httpapi/`.

## Goal

- Restore Context size to Limits above Max response, in both Simple and Advanced.
- Treat Scroll as the context window with an internal allocation split, not a separate feature.
- Keep Preset and the Simple formula in Simple only; Advanced exposes explicit R/V/C shares.
- Make Context size mandatory in the editor, defaulting to model max or 32768.
- Remove `reset to shipped` and the duplicate Simple MCW control.
- Keep cache lifecycle in a separate lower collapsed section.

## Locked decisions

- Context size is required for `chat` and `multimodal`; no blank or unset state in the UI.
- Default is the model catalog max. Unknown model max uses 32768, visibly editable.
- Existing blank rows fill on editor load; save persists. Legacy runtime fallback remains until the deferred backfill.
- Model changes update Context size only while the value is untouched/default; explicit values are never overwritten.
- Preset is Simple-only. Ramp min/max are not editable. Formula scale is removed from the UI.
- Advanced requires all three shares, each 0..1, sum <= 1. Summary is derived only and never stored.
- Advanced prefill calls the server-owned Simple split. It runs only when shares are absent; `Recompute from Simple` forces replacement.
- Invalid stored Advanced data uses the stored Simple preset at runtime and warns; the editor blocks saving until fixed.
- Cache lifecycle stays in a lower collapsed section. `reset to shipped` is removed.
- No preview/bar is added.

## Target layout

```text
Limits
  Mode [ Simple v ]        Preset [ Balanced v ]      <- Preset only in Simple
  Context size [ 32768 ] [32k] [64k] [model max]      <- required, always visible
  Advanced only, collapsed:
    > Allocation shares     R / V / C explicit, S derived
    > Protected blocks
    > Rebuild cadence
  Max response [ ... ] [chips]
  Streaming (SSE)
```

## Contracts

- `POST /connections/scroll-shares` takes `{context_size, preset, ramp_min, ramp_max}`, reads the profile compression key, and returns the Simple split. It persists nothing and never returns blocks.
- `api.validateScroll` rejects incomplete or over-100 Advanced shares.
- `scroll.resolveShares` falls back to the stored Simple preset for invalid Advanced data and appends a warning.
- `scroll.SimpleShares` is the one prefill arithmetic; the browser never re-implements the formula.
- `configuration-owners.md` and `prompting-scroll.md` carry the precedence and all-or-nothing contract.

## Phases

- [x] Server: `SimpleShares`, Advanced fallback warning, validation, endpoint, tests.
- [x] WebUI: mandatory Context size, model-max/32768 default, untouched tracking.
- [x] WebUI: Limits layout, Simple/Advanced fields, collapsed groups, remove formula scale.
- [x] WebUI: server prefill, Recompute from Simple, save validation.
- [x] WebUI: lower Cache lifecycle section, remove reset, copy.
- [x] Tests: Go and WebUI suites.
- [x] Docs/generated docs, five-viewport manual verification, packaged build.
- [x] Manual: 390x844, 768x1024, 1024x768, 1280x800, 1440x900; no page overflow; one required Context size above Max response; Preset only Simple; Advanced groups collapsed; server prefill; Cache lifecycle lower and collapsed; no reset.
- [ ] Deferred: backfill blank connection context sizes, reject blank at the API, remove the legacy 48000 fallback.
