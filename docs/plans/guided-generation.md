# Guided generation

Open work for D-158 and D-144, plus the guided-universe UX report. Owners: `server/src/guided/`, `defaults/defines/guided_<scope>.txt`, `webui/app/src/components/library/`, and `webui/app/src/components/settings/settings-guided.ts`.

## D-158 - guided content scopes

- Chain guided character generation from a universe result and add a universe-linked guided lorebook scope.
- Extend the existing guided scope/template/schema system (`defaults/defines/guided_<scope>.txt`, `/guided`, stepper/step bodies), not a parallel flow.
- `guided.KindCharacter` currently feeds only the one-shot `guided-card-form`; there is no lorebook kind/template.
- See the archived `scoped-configuration.md` section "Content defaults and guided generation" by name; do not link the archive.

## D-144 - guided diagnostics

- When a guided scope returns unparseable JSON, the 422 body carries `raw`; the WebUI shows only `error`.
- Surface the raw text or its tail in the dialog; distinguish a provider stop from the connection's output cap from a genuinely malformed reply.
- Offer copy/retry and a hint to shorten the brief or raise the connection's `max_tokens`/`max_completion_tokens`.
- The server may return the provider `finish_reason`/response id and flag an unbalanced JSON tail.

## Guided universe UX report

- The universe wizard uses a page toggle instead of a dual-panel layout (left control, right output).
- Scenario and greeting generation run single-threaded; allow concurrent requests while the user chooses, and show thinking, pending, and complete states.
- An accepted draft does not autosave; the end of the full guided prompt should save the universe instead of forcing a second save.
- Verify the current `guided-wizard`, `guided-step-base`, `guided-scenario-step`, `guided-greeting-step`, and `settings-guided` before editing.
