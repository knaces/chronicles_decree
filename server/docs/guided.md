# Guided generation

**Purpose.** Generate structured content artifacts (universe, scenarios, greetings, character sheet; later lorebooks) from a short brief through a template + JSON schema contract. The model proposes, the server parses and validates, the host surface saves through the normal routes. No guided session lives on the server.

## Core concepts

- **Scope kind:** registry-backed set (`universe | scenario | greeting | character` shipped; new kinds such as D-158 lorebook/chained character register via `Registry().Register` with `KindSpec{Kind, Template, Schema, AllowedInputs, Validate}`). Each kind maps to an effective template, a JSON schema, and a parser/validator; generation holds no guided kind allowlist. Profile overrides validate through the same registry (all registered kinds, each with its allowed inputs).
- **Template:** shipped define `defaults/defines/guided_<kind>.jsonc` (`{kind, version, template, schema}`, strict shape) -> profile override `guided.<kind>.template`/`.schema` (empty = shipped; validated through the registry-backed override validator on profile patch) -> per-request override (never persists). Template grammar: single-pass `{{NAME}}` substitution over the context map (`{{SCHEMA}}` canonical effective schema JSON, `{{CONTEXT}}` optional reference context; introduced values not re-expanded), at most one conditional `{{IF NAME}}...{{END}}`, exactly one `{{BRIEF}}` split marker; unresolved/unknown braces fail typed; runtime macros (`{{user}}`, `{{universe}}`, `{{self}}`, `{{party}}`, `{{allparty}}`, `{{allnotuser}}`, `{{firstnotuser}}`, `{{image_model}}`) pass through literally. Render splits at `{{BRIEF}}`: system = prefix, user = brief + suffix.
- **Schema:** non-empty JSON schema for the artifact. Prompt fit is checked with the same builder/tokenizer/connection limits before any provider call; preview renders the same prompt without calling a provider.
- **Connection:** request `connection_id` -> profile `guided.connection_id` (validated on profile patch, scanned by connection delete guard) -> typed `not_configured` 400 when empty; non-chat connection -> 400 validation. Provider calls use the exported provider streaming seam (`OpenChat`/`ChatStream`).
- **Artifact:** validated result (or typed validation error) returned to the client; persistence only through normal library routes. JSON extraction supports balanced/fenced/JSONC blocks; raw output truncated and never trusted.

## Flow

1. `GET /guided` (`GuidedCatalogResponse`) returns effective kinds/catalog plus template/schema source info (shipped vs profile/request override availability; no provider call); `POST /guided/preview` (`GuidedPreviewRequest` -> `GuidedPreviewResponse`) renders a synchronous preview and checks fit with the same builder/tokenizer/connection limits (no provider call, no action record, no mutation); a guided `card` action on `POST /guided/actions` (`guided` owner queue, job kind `guided`) takes `{kind, brief, template?, schema?, connection_id?, context?}` (same `context` as preview; streamable/cancelable via [streaming.md](streaming.md)). Card validation runs at generation admission through the space-composed `ValidateAction` hook (`guided.Manager.ValidateAction`: strict payload decode, registry kind membership, template/schema resolution/precedence, connection resolution, fit) before any action row/job (400 JSON pre-header; no provider call); replays of accepted actions skip validation; HTTP handlers add no separate preflight.
2. Server resolves template/schema (shipped -> profile -> request), checks connection/fit, calls the provider through the provider layer using the shared `generation.StreamWithPreDeltaRetry` seam (open-before-delta, `throttled`, adaptive settings injected from the profile settings owner rather than local defaults; settings errors surface as job errors), extracts JSON (balanced JSON, supports fenced/JSONC blocks), and runs the kind parser/validator (schema first, then kind contract: greeting requires greetings, instruction names unique/lower_snake_case, character description required).
3. Success emits `artifact` kind `guided` with row `{kind, artifact}` and terminal `job_done`; failure emits typed error (validation/fit before job start -> 400; provider -> `upstream` 502; malformed/truncated/contract failure -> `guided_invalid` 422 with details `{kind, reason, message, raw_tail, finish_reason, response_id, truncated, truncation_cause?, validation_errors?}` after headers via stream error event). Output-cap finish reasons are treated as truncated and never trusted; `truncation_cause` is the single truncation naming.
4. Client stepper holds request state locally (closing keeps the client session requests; reopened state revives), chains allowed steps (`next_kinds`: universe shell -> scenarios -> greetings; scenario -> greetings; greeting; character), applies merge targets, and saves through collection routes.

## Stepper, context, merge targets

- **Chaining:** universe-level 3-level stepper: universe shell -> scenarios -> greetings (scenario -> greetings; greeting; character); each step carries the host-draft context as request `context`.
- **Context parity:** preview and card generation accept the same `context`; the server formats the provided context once and feeds the identical formatted prompt to both paths so preview and generation cannot drift.
- **Session lifecycle:** client holds requests locally; closing keeps session requests; accepting one draft never waits for or cancels another; the stale-host guard disables Finish when the host draft changed after requests were created.
- **Merge targets:** universe replaces the shell (identity/tags/note/example/instructions/post_instructions); scenarios are appended with unique names; greeting targets the selected scenario's `greetings` (append or replace); character inserts into a character draft (name required); per-request accept/reject; the host draft owns all changes; guided never writes the server; host Save is the only write.

## Ownership

| Concern | Owner | Rule |
|---|---|---|
| Kind registry, template/schema resolution, profile override validation | guided manager | shipped defaults + profile config; registry-backed for all registered kinds |
| Admission validation and scheduler connection hint | guided manager via space-composed generation hooks | `ValidateAction` / `ConnectionHint`; no provider call |
| Provider call (pre-delta retries), parsing, validation, preview | guided manager + shared generation retry seam | via provider layer; supports preview and job seam |
| Stepper/session state, host draft, merge targets | UI host layer | never persisted server-side; host draft owns all changes; host Save is the only write |
| Artifact persistence | library managers | guided never writes entities directly |

## Invariants

- Validation is server-side and authoritative; client pre-validation is UX only.
- No server-side guided session: the same brief + overrides + formatted context + response reproduce the same validation.
- Guided never writes a chat row or library entity; host Save writes through normal routes; the only guided-owned write is an explicit profile template override.
- Error payloads distinguish validation failure, fit failure, provider failure, and malformed output; raw output is truncated and never trusted.
- Preview and card generation share one formatted host-context path; preview cannot drift from generation.
- Accepting one draft never waits for or cancels another; stale host draft disables Finish.
- One template/schema contract serves every kind, including character (no separate legacy system/user split).

## Failure modes

- Missing or blank template/schema -> `not_configured` (400); non-chat connection -> 400; fit failure -> 400 naming tokens/context/cap; provider error -> 502; malformed or truncated output -> 422 `guided_invalid` with raw tail.
- Invalid card payload/unknown kind/bad override template or schema -> 400 validation before any action row/job; empty input, no greetings, duplicate names -> 400 before provider call.
- Output-cap truncation, provider stop, and malformed JSON are distinguishable (D-144 diagnostics); error details carry raw tail, finish reason, response id, truncation cause, and validation errors.
- Stale host draft after requests exist disables Finish until the host draft matches; closing a host keeps in-flight client session requests.

## Future hooks

- **D-158:** add lorebook kind and chain character generation from a universe result inside the same template/schema/parser registry.
- **D-144:** surface 422 raw tail in the dialog, distinguish truncation causes, expose finish reason/response id, offer copy/retry.
- Guided generation runs as `card` actions/jobs on the shared owner queue/stream; previews stay synchronous; the guided manager interface stays.

## Dropped legacy

- Server-side guided session/wizard state; HTTP-handler provider calls with no seam; separate legacy character prompt path; non-registry kind switch; guided writes or merge-side server mutation; preview/generation context drift.
