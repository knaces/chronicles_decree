# Guided scenario creation (G.Add)

**Status:** Implemented 2026-11-24; extended 2026-11-24 by
[guided-scopes.md](guided-scopes.md). This page records the original G.Add
slice; the current scenario scope uses the profile-editable
`guided_scenario.txt` template, one scenario per request, 2–4 greetings, and the
scope chain. **Output-cap note (2026-11-24):** the fixed `MaxTokens: 4096` and
the output-reserve fit check described below were replaced by the selected
connection's own `params.chat` options; see
[guided-scopes.md](guided-scopes.md).
**Related:** D-053 (guided universe/character cards), D-103 (guided universe
chain), D-142 (scenario G.Add), D-103 resolution in
[guided-scopes.md](guided-scopes.md).

## Goal

Add a scenario-level guided draft inside the universe editor. The Scenarios
section gains a **G.Add** (Guided Add) button next to **+ add**. G.Add explains
what a scenario is, takes a short brief, sends the current universe (plus
optional lore/cast and a few existing scenarios) to a chosen chat connection,
and returns one scenario the user can edit and add to the unsaved card draft, or
send back to the brief step for another attempt.

Nothing is saved by the wizard. Adding the scenario updates the editor draft;
the normal **save universe** path persists the card.

This is a stateless one-artifact slice of the planned guided universe chain
(D-103). The endpoint, reference shaping, token preview, and field editor are
reusable by that chain; D-103 keeps ownership of multi-step session state and
final assembly.

## Reuse map

| Need | Existing seam |
|---|---|
| Prompt composition / JSON extraction / validation | `server/src/guided/` (`Build`, `Parse`, `ExtractJSON`) |
| Provider call and connection rules | `POST /guided/card` + `api.Client.Stream`, chat/multimodal check |
| Prompt text | `defaults.User.Guided` + `defaults/defines/instructions.json` |
| Dialogue chrome and connection picker behavior | `guided-card-form` patterns, `state/connections.ts` (`connectionsFor`, `connectionSelectOptions`) |
| Tokenizer | `tokenizer.ForConnection` (same path as `POST /tokens`) |
| Scenario shape and validation | `universe.Scenario`, `validateCardNames`, `state/universe-form.ts` |
| `<<<` / `>>>` text blocks | `jsonc.Expand` (the same expansion the universe loader uses) |
| Scenario field UI | `universe-rules-views.ts` scenario body (extract to a shared renderer) |
| Dialog hosts | `universe-editor` + `universe-rules-views` |

Do not add a second generation pipeline. The scenario is a new kind on the
existing guided endpoint plus a read-only preview operation.

## LLM payload

The payload follows the requested five-part order. The conceptual section is a
short explanation of the world/lore/cast/scenario relationship and the job, not
a field-by-field data-model catalog. The schematic carries the field detail.

1. **System: purpose and conceptual frame**
   - Primary purpose: generate a specialized JSON payload that configures an
     LLM chat/roleplay session. The card JSON is read by the same parser as the
     rest of the universe catalog, so it is data the engine can execute — not a
     prose document.
   - General frame, in plain language: the **universe** is the world frame and
     its base instruction payload; **lore** is optional reference material;
     **characters** are the recurring cast; a **scenario** is a single-select
     finetune layered on that world with its own situation, focus, pacing, or
     opening. The job is to write **one** scenario that fits those references
     and the brief, stays compatible with the universe, works as a single-select
     variant, and never speaks/decides for `{{user}}`.
   - Field semantics the model must internalize:
     - `name` and `note` are authoring metadata. They help a human choose and
       organize cards; they are not canon and are never sent to the chat model.
     - `instruction` (and the scenario-scoped `post_instruction`) is the primary
       prompt payload. It is what actually shapes the chat environment and is
       composed with the universe's base instructions while the scenario is
       active.
     - `first_messages` is the opening scene; `image_style` biases image prompt
       generation only.
   - Do not enumerate every field here and do not restate the reference data.
2. **User: reference data**
   - `## Reference: Universe` — display name, note, tags, `example`,
     `party_example`, every base instruction set (`name`, `note`,
     `instructions`), and post instructions.
   - `## Reference: Lore` — included only when the toggle is on and entries
     exist: entry names, descriptions, and keyword hints (not trigger numbers).
   - `## Reference: Characters` — included only when the toggle is on and the
     card has local cast cards: name, note, personality, example, description,
     notes, and extra entries. No ids/source metadata.
   - `## Reference: Example scenarios` — up to 3 randomly sampled existing
     scenarios from the current draft, full content (name, note, instruction,
     post instruction, image style, greetings). Omitted when the card has none.
   - All references come from the current **unsaved** editor draft.
   - The model sees names and notes as context, but writes the behavior in the
     instruction payload; the payload builder passes both through unchanged.
3. **User: scenario schematic** — the exact JSON object shape and rules for one
   scenario (fields, greetings requirement, unique lower-snake-case name, no
   second universe). The schema may use the existing `<<<` / `>>>` text-block
   convention for long prose; `jsonc.Expand` handles it on the way back in.
4. **User: brief** — the user's text.
5. **User: closing purpose** — one short restatement: draft exactly one scenario
   for the universe above and return only the JSON object.

The schematic sits between the reference data and the brief, per the requested
order. The existing `GuidedPrompt` fields map as:

- `System` → part 1.
- `Schema` → part 3.
- `User` → the closing purpose (part 5). `BuildScenario` inserts the `## User
  brief` section itself, so the template carries the closing sentence rather
  than duplicating the brief.

`guided.BuildScenario` owns this composition. The token preview calls the same
builder, so the counter and the generation request cannot drift.

## Server design

### Request

Extend the guided request (keeping the existing `/guided/card` route for now;
the path can be renamed to `/guided/draft` when D-103 lands):

```json
{
  "kind": "scenario",
  "input": "a quiet late-night arrival with the harbor fogged in",
  "connection_id": 12,
  "scenario": {
    "universe": {
      "name": "7L7_Glass Harbor",
      "note": "...",
      "tags": ["mystery"],
      "example": "...",
      "party_example": "...",
      "instructions": [{ "name": "core", "note": "...", "instructions": "..." }],
      "post_instructions": [{ "name": "guard", "note": "...", "instructions": "..." }]
    },
    "lore": { "harbor_bell": { "description": "...", "keyword": ["bell"] } },
    "characters": [{ "name": "...", "description": { "content": "..." } }],
    "examples": [{ "name": "low_tide", "instruction": "...", "first_messages": ["..."] }],
    "taken_names": ["core", "guard", "low_tide", "..."],
    "include_lore": true,
    "include_characters": true
  }
}
```

Decisions:

- The **client** applies the Include Lore/Include Characters toggles and samples
  the up-to-3 examples. The server formats exactly the sections it receives, so
  the preview tokens equal the generation tokens.
- `include_lore`/`include_characters` ride along for diagnostics/validation but
  do not reveal hidden data; the sections are already omitted when off.
- `taken_names` is validation-only and never enters the prompt. It lets the
  server reject a name that collides with any instruction, post instruction, or
  scenario — including scenarios not sampled as examples.
- `kind=scenario` requires a non-empty `scenario` block; other kinds ignore it.

### Types and parsing

- `guided.KindScenario`.
- `guided.Result` gains `Scenario *universe.Scenario`.
- `guided.ScenarioSource` / `guided.ScenarioUniverse` / reference types mirror
  the TS request shapes; lore/characters use compact structs so JSON unknown
  fields do not force a full card decode.
- `guided.BuildScenario(input, prompt, source)` returns the system + user
  messages in the order above.
- `guided.ParseScenario(text, source)`:
  - `ExtractJSON`, then `jsonc.Expand` before decoding into
    `universe.Scenario`. This is the same expansion the universe loader uses,
    so `<<<` / `>>>` text blocks work in generated JSON; no second delimiter
    parser is added.
  - Trim the name; require it; require at least one non-empty greeting.
  - Reject a name in `taken_names`.
  - Drop empty greeting strings.
  - Return `guided_invalid` (422 + raw text) when unusable.
- Reuse `universe.Scenario` as the result shape; no separate scenario model.

### Routes

- `POST /guided/card` — add `kind=scenario` and the optional `scenario` source to
  the existing handler. The provider call stays the same (`MaxTokens: 4096`,
  non-streaming). The existing universe/character behavior is unchanged.
- `POST /guided/preview` — same request shape; builds the messages and counts
  them with the selected connection's tokenizer (same resolution as
  `POST /tokens`), returning:

  ```json
  {
    "tokens": 12345,
    "encoding": "cl100k_base",
    "sections": [
      { "role": "system", "tokens": 900 },
      { "role": "user", "tokens": 11445 }
    ]
  }
  ```

  No provider call. Invalid connection/kind → 400 validation/not_configured.
- Both routes guard connection choice and chat capability. The generation route
  additionally refuses when the payload cannot fit the connection's
  `context_size` plus the 4096-token output reserve (when `context_size > 0`),
  with a clear validation error; the UI warns and disables Generate before that.
- Prompts live in `defaults/defines/instructions.json` as
  `user.guided.scenario.{system,schema,user}`. Add `Scenario` to
  `defaults.GuidedDefaults`, the fallback, and the merge backfills.
  `seedProfileDefaults` already runs `defaults.EnsureUser`, so existing profiles
  inherit the new surface without a migration.

## Web UI design

### Entry point

`renderScenarioSection` in `universe-rules-views.ts` adds **G.Add** beside
**+ add**. It calls a host method (`openGuidedScenario`) on `universe-editor`;
the editor owns `_guidedOpen` and renders `<guided-scenario-form>` with the
current `draft()` card and its display name.

### Wizard

New `components/library/guided-scenario-form.ts` (stateless one-draft dialog):

**Brief step**
- Two or three sentences explaining a scenario: a single-select finetune added
  to the universe's base rules, with a situation/focus/pacing and an opening
  greeting; it does not replace the universe.
- Brief textarea with a scenario-specific placeholder. When the card has
  scenarios, show one random existing scenario as a collapsible example beside
  the brief.
- Chat connection select: the shared `connectionsFor(..., "chat")` list and
  `connectionSelectOptions`; no connections → hint to Settings → Connections
  and a disabled Generate.
- Reference controls:
  - **Include lore** toggle (universe lorebook; default on when entries exist,
    with the entry count).
  - **Include characters** toggle (universe card cast; default on when present,
    with the cast count).
  - "Examples: A, B, C" line for the 1–3 sampled full scenarios; sampled once
    when the dialog opens so preview and generation agree.
- Payload counter: debounced `POST /guided/preview` on brief/connection/toggle
  changes, with a sequence guard. Show `payload: N tok` (+ encoding title) and,
  when the connection has a context size, `of N ctx`; warn/disable Generate when
  the payload plus the 4096-token output reserve exceeds it.
- Generate.

**Review step**
- Render the draft as editable scenario fields (name, note, instruction, post
  instruction, image style, greetings) and validate the name against the current
  card's names.
- **Add scenario** appends to the unsaved card draft, expands the new row,
  closes the dialog, and toasts "scenario added — save the universe to keep it."
- **Back** returns to the brief step with the brief, connection, toggles, and
  sampled examples preserved, so the user can change the input or settings and
  Generate again. There is no separate Regenerate button.
- A top-right **X** closes/cancels at any time, including while a draft is
  generating (the late response is ignored). Clicking outside the dialog does
  **not** close it: the guide holds the brief, settings, and generated draft, so
  an accidental backdrop click must not discard them. Escape still closes the
  dialog (the app's universal escape), the footer Cancel button is available in
  the brief step, and the top-right X is the explicit close control.

### Reuse and reuse-extraction

- Extract the scenario body fields from `universe-rules-views.ts` into a shared
  presentational `components/library/scenario-fields.ts` used by both the normal
  scenario row and the review step, so labels, help text, greeting editing, and
  field defaults cannot drift. The normal row keeps its compact name/note header
  and passes a flag that hides the duplicate identity fields in the body.
- Reuse `state/connections.ts`, `state/tokens.ts` (or the preview call
  directly), `api/errors.ts`, `sharedStyles`/`uiStyles`, and `ui-toggle` for
  the switches.
- Pure helpers in `state/guided-scenario.ts` (unit-tested):
  - sample up to 3 full scenarios (Fisher–Yates over a copy);
  - build the request source from the card + toggles + sampled examples;
  - collect `taken_names`;
  - check a draft scenario name against the current card.
- Host integration: on `guided-scenario-add`, validate names, append the
  scenario to the editor's scenario list, and expand the new row.

## Files and tests

**Server**
- `server/src/guided/guided.go`, `guided_test.go` — kind, builder, parser,
  reference formatting, payload order.
- `server/src/defaults/types.go`, `fallback.go`, `merge.go`,
  `defaults_test.go`/`defaults_fallback_test.go` — scenario prompt + backfill.
- `server/src/httpapi/guided_routes.go`, `guided_routes_test.go`,
  `httpapi.go` — kind branch, preview, validation/fit errors.
- Generated: `docs/generated/defaults.md`, `routes.md`, `api-requests.md`,
  `tests.md`.

**Web UI**
- `api/types-guided.ts`, `api/client.ts` — scenario source/result, preview.
- `components/library/guided-scenario-form.ts` + test.
- `components/library/scenario-fields.ts` + test.
- `components/library/universe-rules-views.ts`, `universe-editor.ts`,
  `universe-editor.test.ts` — G.Add, append/expand, collision handling.
- `state/guided-scenario.ts` + test.
- `docs/plans/guided-scenario.md`, `docs/routing.md`, `docs/systems.md`,
  `AGENTS.md`, `docs/plans/PLAN.md`, and the day's
  `docs/archive/logs/YYYY-MM-DD.md` entry.

**Verification**
- `go test ./src/guided ./src/defaults ./src/httpapi`
- `go vet ./...`
- `npm test`, `npm run lint:unused`, `npm run build`
- `scripts/docs.ps1 -Check`
- Manual: G.Add on a card with instructions/lore/cast/scenarios; preview count
  updates with toggles and brief; generate against a real chat connection;
  review/edit/back-to-brief/generate again/add; save; cancel leaves the draft
  untouched; name collision blocked; no-connection path; over-context
  warning/disable.

## Out of scope (v1)

- Feedback-driven revision ("what should change?"). Back + Generate covers the
  retry loop; a later pass can add a revision note.
- Guided editing of an existing scenario (G.Add only).
- Auto-saving the card or adding the scenario on generation.
- D-103's session/sequence state, multi-artifact drafts, and final assembly.
- Renaming `/guided/card` to `/guided/draft`.
