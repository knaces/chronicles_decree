# Guided generation

**Purpose.** Generate structured content artifacts (universe, scenarios, greetings, character sheet; later lorebooks) from a short brief through a template + JSON schema contract. The model proposes, the server parses and validates, the host surface saves through the normal routes. No guided session lives on the server.

## Core concepts

- **Scope kind:** closed set `universe | scenario | greeting | character`, held in a registry so new kinds (D-158 lorebook, chained character) stay declarative. Each kind maps to an effective template, a JSON schema, and a parser/validator.
- **Template:** shipped default per kind -> profile override -> per-request override. Single-pass substitution (`{{NAME}}`), one conditional block, and exactly one structured split carrying the brief; unresolved tags fail. Runtime macros pass through.
- **Schema:** non-empty JSON schema for the artifact. Prompt fit is checked with the same builder/tokenizer/connection limits before any provider call; preview renders the same prompt without calling a provider.
- **Artifact:** validated result (or typed validation error) returned to the client; persistence only through normal library routes.

## Flow

1. `GET /guided` returns effective scopes and catalog; `POST /guided/preview` renders a synchronous preview (no provider call, no action); a guided `card` action on the `guided` owner queue takes a brief, kind, and optional template/schema override (streamable/cancelable via [streaming.md](streaming.md)).
2. Server resolves template/schema (shipped -> profile -> request), checks connection/fit, calls the provider through the provider layer, extracts JSON (balanced JSON, supports fenced/JSONC blocks), and runs the kind parser/validator.
3. Success returns the parsed artifact; failure returns a typed error (validation, fit, provider, malformed).
4. Client stepper holds request state locally (revived across window close), chains allowed steps (universe -> scenarios -> greetings; later chained scopes), and saves through collection routes.

## Ownership

| Concern | Owner | Rule |
|---|---|---|
| Template/schema resolution and profile overrides | guided manager | shipped defaults + profile config |
| Provider call, parsing, validation, preview | guided manager | via provider layer; supports preview and job seam |
| Stepper/session state | UI host layer | never persisted server-side |
| Artifact persistence | library managers | guided never writes entities directly |

## Invariants

- Validation is server-side and authoritative; client pre-validation is UX only.
- No server-side guided session: the same brief + overrides + response reproduce the same validation.
- Guided never writes a chat row or library entity; the only write is an explicit profile template override.
- Error payloads distinguish validation failure, fit failure, provider failure, and malformed output; raw output is truncated and never trusted.
- One template/schema contract serves every kind, including character (no separate legacy system/user split).

## Failure modes

- Missing or blank template/schema -> `not_configured` (400); non-chat connection -> 400; fit failure -> 400 naming tokens/context/cap; provider error -> 502; malformed or truncated output -> 422 `guided_invalid` with raw tail.
- Empty input, no greetings, duplicate names -> 400 before provider call.
- Output-cap truncation, provider stop, and malformed JSON are distinguishable (D-144 diagnostics).

## Future hooks

- **D-158:** add lorebook kind and chain character generation from a universe result inside the same template/schema/parser registry.
- **D-144:** surface 422 raw tail in the dialog, distinguish truncation causes, expose finish reason/response id, offer copy/retry.
- Guided generation runs as `card` actions/jobs on the shared owner queue/stream; previews stay synchronous; the guided manager interface stays.

## Dropped legacy

- Server-side guided session/wizard state; HTTP-handler provider calls with no seam; separate legacy character prompt path; non-registry kind switch.
