# Guided universe UX report (archived 2026-12-01)

Landed guided-universe workspace.

- `guided-wizard` is a dual-panel workspace: left briefs/review, right request list with queued, running, done, and error states.
- `state/guided-drafts.ts` runs independent universe/scenario/greeting requests; accepting a completed result does not cancel or wait for another request.
- The review panel saves the universe through `PUT /universes/{name}`, confirms overwrite, and offers a rename on decline; `settings-universes` reloads and selects the saved card.
- Standalone `guided-scenario-form` and `guided-greeting-form` keep the shared step bodies; `GuidedStepBase` still owns preview and per-run template overrides.
- Streaming "thinking" remains a follow-up: it needs a guided SSE endpoint, not a change to the request store.
