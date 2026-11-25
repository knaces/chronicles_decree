# Plan

## Active

- [x] Plan 1 scoped configuration C0-C6 (seed store, provenance, effective values, UI provenance, verification/cleanup).
- [x] Plan 1 follow-ups: `CO-25` single lorebook matcher shape (`match` only), `D-155` reduced starter import (`app.starter`).
- [x] UI Plan 2 picker adoption: unified multi-mode `ui-picker` replaced `ui-select` + `ui-multiselect` — plan: [ui-picker.md](ui-picker.md) (landed 2026-11-25).
- [x] UI Plan 2 utility-CSS sweep: `.muted`/`.error`/`.spacer` moved to `sharedStyles`, `#6fbf73` replaced with `var(--success)` (landed 2026-11-25).
- [x] `D-147` guided step consolidation: `GuidedStepBase` reactive base class owns the shared guide/preview/fit/error shell; the three step bodies are markup and hooks (landed 2026-11-25).
- [x] Correctness: `B-201`/`B-202` entity Imagine snapshot + async job response — plan: [entity-imagine-async.md](entity-imagine-async.md) (landed 2026-11-25).
- [x] Correctness: `B-205` `/defaults` contract, `B-212` dead Imagine fields, `CO-07`/`CO-08` compression preview (landed 2026-11-25).
- [x] Correctness: close out [correctness-hardening.md](correctness-hardening.md) H2/H4/H6 (status corrections, continue origin + filter, canonical image focus, dead-code removal, sparse context patch) (landed 2026-11-25).
- [x] Server seams `D-153`/H3: P1–P8 landed 2026-11-25; `R-211` image stage deferred — plan: [server-seams.md](server-seams.md).

## Deferred

- [ ] `D-143` seed-update notification for existing profiles.
- [ ] `D-154` documentation Tier 1/Tier 2 verification passes (pages carry `unverified extraction` until then).
- [ ] `D-157` connection-panel quick set for profile connection-type defaults.
- [ ] `D-158` guided content scopes (chained character generation, guided lorebook scope).
- [ ] `R-208` token/timestamp formatter unification (decide per-surface rounding first).
- [ ] `R-215`/`R-216` shared `lastChatConnection` and store-backed panels (with Plan 2).
- [ ] `R-211` image stage with P9 (confirm negative-prompt/snapshot differences first); `R-212`/`R-213` stay parked as high-churn.
