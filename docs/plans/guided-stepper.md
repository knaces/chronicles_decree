# Guided stepper and the two-step scenario

**Status:** Planned 2026-11-24. Supersedes the UI portion of
[guided-scopes.md](guided-scopes.md); the server scope/template work there is
retained.
**Related:** D-103, D-142, D-143, [ui-components.md](../ui-components.md),
[theming.md](../theming.md).

## Goal

Guided creation is a **multi-page stepper**, not a one-shot "do everything"
call. The scenario scope is **greeting-free** everywhere. Greetings are always
a separate step, and the same greeting step is reused in:

1. **Scenario generation (G.Add)** — Scenario → Greetings → Add.
2. **Universe generation** — Universe shell → Scenarios → Greetings → Review.
3. **Standalone greeting additions (G.Greetings)** — the greeting step only.

This guarantees greeting generation can be added, skipped, rerun, and edited
independently in every surface.

## Server contract correction

- The **scenario scope** never produces `first_messages`. Remove
  `GREETINGS`/`OmitGreetings` from the scenario contract, drop the greeting
  rules from `guided_scenario.txt`, and remove `first_messages` from the
  scenario schema. `ParseScenario` accepts an absent/empty list and always
  returns an empty list.
- The **greeting scope** is the only producer of `first_messages`. It is
  required after a scenario in the wizard/G.Add flows, and optional as a
  standalone addition on an existing scenario.
- The universe scope remains the shell only.
- No new server session state: the step state is in the browser; every request
  stays one artifact.

## Component decisions

| Need | Decision |
|---|---|
| Stepper | Add `ui-stepper` (Phase 1). Two consumers: G.Add two-step and the universe wizard. |
| Modal shell | Add `ui-dialog` (Phase 1) and refactor the guided forms onto it. Four consumers. |
| Listbox | No new component. `ui-select`/`ui-multiselect`; `pick-panel` for large searchable lists. Extend `pick-panel` ARIA/keyboard if needed. |
| Panel | No generic panel yet. Use `uiStyles` sections/fieldsets, `override-views`, or `library-shell` depending on the page. |
| Fieldset | No component. Native `<fieldset>/<legend>` + `uiStyles`. |
| Dataview | No generic component. `pick-panel` + `virtual-list`. |
| Drawer | Deferred; mobile rails already use an overlay pattern. |
| Tooltip | `ui-help`. |
| Tabs | `ui-tabs` for view switching; not for the wizard. |

## Shared step bodies

Split the current guided forms into reusable bodies so the dialogs and the
wizard mount the same implementation:

- `guided-universe-body` — brief, connection, payload count, advanced prompt,
  result summary (from `guided-card-form`).
- `guided-scenario-body` — include toggles, same-universe examples + reroll,
  count/parallel, review with `scenario-fields` **without greetings** (from
  `guided-scenario-form`).
- `guided-greeting-body` — brief, references, existing greetings, review list
  (from `guided-greeting-form`).
- Review — `universe-editor` bound to the assembled draft, with the normal save
  path.

`scenario-fields` keeps `hide-greetings` so the scenario body and the greeting
body own their own fields without duplication.

## G.Add two-step

Use `ui-stepper` inside the existing dialog (or a wider dialog) with two steps:

1. **Scenario** — one scenario request, greeting-free; review/edit with
   `scenario-fields` (greetings hidden).
2. **Greetings** — `guided-greeting-body` for the draft scenario; generate,
   edit, add/remove; optional, but recommended. Then **Add scenario** appends
   the scenario with its generated `first_messages`.

The same two-step surface is used for a new scenario in the universe wizard.
Standalone G.Greetings runs the greeting body against an existing scenario.

## Universe wizard

Full-page creation surface (settings-like), not a master-detail fork:

1. **Universe shell** — `guided-universe-body`; result summary.
2. **Scenarios** — `guided-scenario-body`; generate one or more in parallel,
   edit/delete, generate more. Each accepted scenario is greeting-free.
3. **Greetings** — for each accepted scenario, `guided-greeting-body`; status
   per scenario (none/draft/ready).
4. **Review** — assembled card in `universe-editor`; save normally.

`ui-stepper` drives progress and status. Steps are revisitable; Next is gated
on a valid universe for scenarios, and Review is available once a universe
exists. Greetings may be skipped with a visible warning. The wizard owns
in-memory step state; nothing saves until the normal editor save.

## Entry points and removal

- Universe library `guided draft` opens the universe wizard.
- Universe editor `G.Add` opens the two-step scenario dialog.
- Scenario row `G.Greetings` opens the greeting step standalone.
- Remove the `guided-chain` overlay and its test (removed as a stopgap; the
  universe library uses the one-shot `guided-card-form` until the wizard). The
  server scope APIs, templates, profile guides, and `scenario-fields` stay.
- The temporary one-shot universe form must not be presented as the final
  multi-page creation flow.

## Phases

1. **Phase 0** — component audit, this plan, `ui-components.md`, `theming.md`.
2. **Phase 1** — `ui-stepper`, `ui-dialog`, tests, UI kit entries.
3. **Phase 2** — server contract correction (scenario greeting-free), step-body
   extraction, G.Add two-step, universe wizard, and replacing the temporary
   one-shot universe form. The `guided-chain` overlay was already removed as a
   stopgap.
4. **Phase 3** — docs, generated docs, tests, build, commit.

## Verification

- Server: scenario parse rejects/ignores greetings; greeting parse requires a
  set; templates render without greeting variables in the scenario scope.
- UI: stepper keyboard/status/gating; G.Add two-step emits a scenario with
  greetings; universe wizard assembles the card; standalone G.Greetings
  replaces/adds; dialog focus/Escape; no duplicate modal CSS.
- `npm test`, `npm run lint:unused`, `npm run build`,
  `scripts/docs.ps1 -Check`, `scripts/check.ps1 -SkipWebUI`.
- Rebuild the packaged target after Phase 2; never ship the broken chain.
