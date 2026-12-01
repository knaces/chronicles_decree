# Guided scopes and the universe chain

> **Status:** archived 2026-11-27. Landed/superseded record: frozen history,
> not current behavior. Any `Remaining`, `Open questions`, `Gaps`, unchecked
> box, or deferred list below is closed or carried in [PLAN.md](../../plans/PLAN.md);
> never read it as pending work.

**Status:** Landed 2026-11-24. Frozen record; see the banner above.
**Related:** D-103 (guided universe chain), D-142 (scenario G.Add), D-143
(seed/update notifications), D-138 (defines materialization).

## Goal

Guided generation is scope-based rather than one oversized prompt:

- **universe** — the card shell (metadata + base instruction sets + post
  instructions; no scenarios, cast, lore, or regex).
- **scenario** — exactly one scenario for a universe; the chain fires several
  requests in parallel instead of asking one call for a batch.
- **greeting** — the `first_messages` entry-point array for one scenario.
- **lore** / **character** — optional later scopes; character keeps the
  original one-shot dialog.

The chain (`guided-chain`) diverts universe → scenarios → greetings and hands
the assembled card to the normal universe editor for save. The standalone
scenario (`G.Add`) and greeting (`G.Greetings`) forms use the same scope
artifacts.

## Template contract

Templates live in `defaults/defines/guided_<scope>.txt`; the JSON schema stays
in `defaults/defines/instructions.json` under `user.guided.<scope>.schema`.

```
{{NAME}}                  registry value, substituted once
{{IF FLAG:header text}}   header when the flag is true; the line drops when false
{{IF UR:header text}}     the user-message boundary (exactly one per template)
```

`{{IF UR:...}}` renders as the header, the trimmed brief, and everything after
the marker, and that becomes the **user** message. Everything before it is the
**system** message. The brief is not a separate variable, so prose refers to
"the user request" instead of `{{USER_REQUEST}}`.

Substitution is single-pass. Runtime macros (`{{user}}`, `{{self}}`,
`{{party}}`, `{{universe}}`, `{{allparty}}`, `{{allnotuser}}`,
`{{firstnotuser}}`, `{{image_model}}`) pass through untouched, so reference
and example prose reaches the model literally. Any other unresolved tag fails
validation instead of being sent.

Variables and flags:

| Scope | Variables | Flags |
|---|---|---|
| universe | `{{universe_schema}}` | `UR` |
| scenario | `{{METADATA}}`, `{{INSTRUCTIONS}}`, `{{LORE}}`, `{{CHARACTERS}}`, `{{EXAMPLES}}`, `{{scenario_schema}}` | `UR`, `L`, `C`, `EXAMPLE` |
| greeting | `{{METADATA}}`, `{{INSTRUCTIONS}}`, `{{SCENARIO}}`, `{{LORE}}`, `{{CHARACTERS}}`, `{{EXISTING_GREETINGS}}`, `{{greeting_schema}}` | `UR`, `L`, `C`, `EXISTING` |

Flags are computed from the payload the request actually carries, so the
preview and generation cannot drift. `GET /guided` returns this reference so
the Settings editor and the wizard's advanced panel document it in place.

## Storage and editing

- The `.txt` files seed the profile prompt snapshot (`profile_defaults`), same
  as the other prompt defaults. An older snapshot with no template is
  backfilled from the shipped file once when the space opens.
- Settings → Profile → **Guided generation** edits one scope at a time. Saves
  go to `user.config.guided.<scope> = {template, schema}` through
  `user.Manager.PatchGuided` (atomic read/merge/write), and
  `DELETE /guided/{kind}` clears the override, restoring the seeded copy.
- The wizard/chain preloads the effective copy and can override it for one run
  without saving. The prompt editor is a collapsed advanced panel.
- Updating a shipped seed on an existing profile is the deferred D-143
  notification project; reset-to-seeded is explicit.

## Server

`POST /guided/card` and `POST /guided/preview` accept
`kind=universe|character|scenario|greeting`, plus `scenario` or `greeting`
references and optional per-run `template`/`schema` overrides. The provider call
uses the selected connection's own `params.chat` options through
`api.ChatOptionsFromParams` (completion cap, sampling, timeout, stream, request
overrides); there is no scope-specific reserve. The preview returns the
connection's `context_size` and effective `output_cap` so the browser's fit
guard uses the same numbers.

- `guided.Build` handles universe (template) and character (legacy
  System/Schema/User).
- `guided.BuildScenario` / `guided.BuildGreeting` build the variables/flags and
  render the template.
- `guided.Parse` parses the universe shell (drops later-step data) or a
  character sheet. `ParseScenario` accepts one object or a one-item
  `{"scenarios":[...]}` envelope, rejects name collisions, and always drops
  `first_messages` (the greeting scope is the only producer). `ParseGreetings`
  accepts `{"first_messages":[...]}`, `{"greetings":[...]}`, or a bare array,
  and caps the set.
- `GET /guided` returns the effective scopes and the documentation catalog;
  `PUT /guided/{kind}` saves, `DELETE /guided/{kind}` resets.

## UI

- **`guided-chain`** — full-screen overlay using `libraryStyles`: sidebar
  (brief, connection, universe shell, parallel scenario count, artifact list,
  advanced prompt) and main panel (shell summary, `scenario-fields` with
  greetings hidden, greeting block). "Use draft" emits the card to the universe
  editor.
- **`guided-scenario-form`** — examples show all up to three full scenarios
  from the same universe, with a reroll; the prompt panel is advanced.
- **`guided-greeting-form`** — optional brief, references, existing greetings,
  review/edit, and "Use greetings".
- **`settings-guided`** — profile editor with scope select, template + schema,
  save/reset, and the `guided-help` reference.
- Scenario rows keep a **G.Greetings** action for a single existing scenario.
- Parallel scenario results that collide on a name are suffixed and reported;
  the review can rename or delete them.

## Out of scope

- Lore and character scopes in the chain (character keeps the one-shot dialog).
- A guided-session protocol beyond the overlay's in-memory state.
- Import/reimport notifications for shipped seeds (D-143).
- A server-side parallel job lane; guided calls stay client-parallel with the
  connection's concurrency guard as the follow-up.

## Verification

- `go test ./src/texttemplate ./src/defaults ./src/guided ./src/httpapi ./src/user ./src/space`
- A shipped-template render test asserts the `.txt` stubs resolve and no
  template tokens leak into the messages.
- `npm test`, `npm run lint:unused`, `npm run build`
- `scripts/docs.ps1 -Check`
