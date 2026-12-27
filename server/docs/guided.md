# Guided generation

**Purpose.** Generate structured content artifacts (universe, scenarios, greetings, character sheet, lorebook, one lore entry) from a short brief through a template + JSON schema contract. The model proposes, the server parses and validates, the host surface saves through the normal routes. No guided session lives on the server.

## Core concepts

- **Scope kind:** registry-backed set (`universe | scenario | greeting | character | lorebook | lore_entry | document` shipped; new kinds register via `Registry().Register` with `KindSpec{Kind, Template, Schema, AllowedInputs, Validate}`). Each kind maps to an effective template, a JSON schema, and a parser/validator; generation holds no guided kind allowlist. Profile overrides validate through the same registry (all registered kinds, each with its allowed inputs).
- **Template:** shipped define `defaults/defines/guided_<kind>.jsonc` (`{kind, version, template, schema}`, strict shape) -> profile override `guided.<kind>.template`/`.schema` (empty = shipped; validated through the registry-backed override validator on profile patch) -> per-request override (never persists). Template grammar: single-pass `{{NAME}}` substitution over the context map (`{{SCHEMA}}` canonical effective schema JSON, `{{CONTEXT}}` optional reference context; introduced values not re-expanded), at most one conditional `{{IF NAME}}...{{END}}`, exactly one `{{BRIEF}}` split marker; unresolved/unknown braces fail typed; runtime macros (`{{user}}`, `{{universe}}`, `{{self}}`, `{{party}}`, `{{allparty}}`, `{{allnotuser}}`, `{{firstnotuser}}`, `{{image_model}}`) pass through literally. Render splits at `{{BRIEF}}`: system = prefix, user = brief + suffix.
- **Schema:** non-empty JSON schema for the artifact. Prompt fit (the prompt within the connection's usable context; the output limit has no part, and one too large for the model's window is lowered per request) is checked with the same builder/tokenizer before any provider call; preview renders the same prompt without calling a provider.
- **Connection:** request `connection_id` -> profile `guided.connection_id` (validated on profile patch, scanned by connection delete guard) -> typed `not_configured` 400 when empty; non-chat connection -> 400 validation. Provider calls use the exported provider streaming seam (`OpenChat`/`ChatStream`).
- **Artifact:** validated result (or typed validation error) returned to the client; persistence only through normal library routes. JSON extraction supports balanced/fenced/JSONC blocks; raw output truncated and never trusted.

## Research (lorebook, lore entry)

- **Scope:** kinds with `KindSpec.Research` (`research` in the catalog) accept `sources` `[{url?, title?, text}]` and `web_search` in preview and card payloads; other kinds refuse both. The user still reviews every entry before anything is saved.
- **Pages:** `POST /guided/page` reads one public page as plain text (`internal/webfetch`, limits in [security.md](security.md#outbound-page-and-image-reads)) and stores nothing. The client shows the text, lets the user cut it, and sends it back as a source, so preview, fit check, retry, and generation use the same text and a job never fetches. A source without `url` is pasted text, for sites that refuse readers.
- **Provider search:** `web_search` sets the provider's own search field (`api.WebSearchProtocol`: OpenRouter server tool `openrouter:web_search`, NanoGPT `web_search`); a field already set in the connection's `extra_params` stays. Allowed only for `web_search_protocols` of the catalog. The provider runs and bills the searches; found text adds input tokens that the fit check cannot see.
- **Untrusted text:** sources are quoted in `<source>` marks ahead of the brief in the user message, never in the system message; marks inside the text are escaped. They are not template variables, so an override cannot drop them. The web search instruction is the app's own and goes at the end of the system message, because a provider may build its search query from the user message.
- **Pages used:** the artifact row carries `sources` `[{url, title?}]`: the picked pages, then the `url_citation` annotations the provider returned (http/https only). A provider that reports none leaves its search invisible here.

## Documents (lorebook)

A document is one more source of the guided lorebook step, beside read pages, pasted text and web search. Reading and joining are the client's; the server sees ordinary guided requests, a few with PDF pages attached.

- **Reading:** PDF with a text layer, Word (`.docx`), Markdown and plain text are read in the browser, and only their text is sent. The app does no OCR.
- **Scanned pages:** PDF pages without text (every page, when a document has almost none) are cut out into PDFs of at most 10 pages. Where the connection takes PDF files ([providers](providers.md#pdf-files)), each is a part of its own, sent as `files` `[{name, data}]` (base64) of a `document` request and read by the model; otherwise the dialog says the pages are not read. These parts run after the text parts, so a provider that refuses them stops a run with all text read, and "Use what is read" goes on without them. Their token count is not known: the fit check leaves it out and the estimate takes a fixed figure a page. On OpenRouter a model without PDF support costs a text recognition fee of its own, which the dialog names.
- **Parts:** with a document attached, all the step's text is cut into parts (6,000 tokens by default). Each part is one request of the `document` kind, run one after another in the app's queue. Web search adds a last part, a `lorebook` request with `web_search`. The brief is optional and says what to take. A part gets the names found before it, so later parts use the same names.
- **Joining:** one entry per subject: the same name, or two entries that each list the other's name as a keyword. A text is appended when it says something new.
- **Draft:** the result is an ordinary lorebook draft, reviewed and saved like any other; nothing is saved before that.
- **Stop and resume:** the run is kept in the browser until its draft is added or discarded. A stop, a failure or a reload keeps every finished part; the part that was in flight is read again. A part whose answer hit the output limit is cut in two on retry. Closing the dialog does not stop the run; the app must stay open.
- **Cost:** an estimate from the token count and, when the connection's price is known, the price, shown before the start.

## Flow

1. `GET /guided` (`GuidedCatalogResponse`) returns effective kinds/catalog plus template/schema source info (shipped vs profile/request override availability; no provider call) and `shipped`, the texts of every kind without overrides, which the profile's override fields start from; `POST /guided/preview` (`GuidedPreviewRequest` -> `GuidedPreviewResponse`) renders a synchronous preview and checks fit with the same builder/tokenizer/connection limits (no provider call, no action record, no mutation); a guided `card` action on `POST /guided/actions` (`guided` owner queue, job kind `guided`) takes `{kind, brief, template?, schema?, connection_id?, context?}` (same `context`, `sources`, and `web_search` as preview; streamable/cancelable via [streaming.md](streaming.md)). Card validation runs at generation admission through the space-composed `ValidateAction` hook (`guided.Manager.ValidateAction`: strict payload decode, registry kind membership, template/schema resolution/precedence, connection resolution, fit) before any action row/job (400 JSON pre-header; no provider call); replays of accepted actions skip validation; HTTP handlers add no separate preflight.
2. Server resolves template/schema (shipped -> profile -> request), checks connection/fit, calls the provider through the provider layer using the shared `generation.StreamWithPreDeltaRetry` seam (open-before-delta, `throttled`, adaptive settings injected from the profile settings owner rather than local defaults; settings errors surface as job errors), extracts JSON (balanced JSON, supports fenced/JSONC blocks), and runs the kind parser/validator (schema first, then kind contract: greeting requires greetings, instruction names unique/lower_snake_case, character description required).
3. Success emits `artifact` kind `guided` with row `{kind, artifact, sources?}` and terminal `job_done`; failure emits typed error (validation/fit before job start -> 400; provider -> `upstream` 502; malformed/truncated/contract failure -> `guided_invalid` 422 with details `{kind, reason, message, raw_tail, finish_reason, response_id, truncated, truncation_cause?, validation_errors?}` after headers via stream error event). Output-cap finish reasons are treated as truncated and never trusted; `truncation_cause` is the single truncation naming.
4. Client stepper holds request state locally (closing keeps the client session requests; reopened state revives), offers every step reachable through `next_kinds` (universe -> scenario -> greeting, lorebook, character; scenario -> greeting), applies merge targets, and saves through collection routes.

## Stepper, context, merge targets

- **Chaining:** a universe host shows all its steps at once, so an existing universe can get lore or characters without generating a shell; each step carries the host-draft context as request `context`. Lorebook and character steps describe the draft with the accepted results already applied, including instruction, scenario, and character text. A chat plays one scenario at a time, so other scenarios go in full only where their text is of use (lorebook, character, lore entry): the universe and scenario steps get their names and notes (the start of the text when there is no note), the greeting step its own scenario in full and the others by name and note.
- **Not in the context:** tags, created by and version of the host are metadata and are left out. The note of a universe is sent; a model writing for the card can use it.
- **Scenario or greeting:** the scenario stays in the prompt for the whole chat and the greeting scrolls out, so the shipped scenario instruction leaves the entry point and quickly changing details (time of day, mood, what happens right now) to the greeting.
- **Context parity:** preview and card generation accept the same `context`; the server formats the provided context once and feeds the identical formatted prompt to both paths so preview and generation cannot drift.
- **Session lifecycle:** client holds requests locally; closing keeps session requests; accepting one draft never waits for or cancels another; Finish adds every finished draft that was not left out, in the order they were written, where only one fits (the universe shell, an open character, one rewritten greeting) the kept one, else the newest, and a draft that would be dropped is named in a confirm first; Finish waits while a draft is being written; the stale-host guard disables Finish when the host draft changed after requests were created.
- **Lorebook artifact:** has the shape of a lorebook bundle item (book fields plus `entries`); every entry is checked with the same rules as a save. The lorebook create route takes no entries, so saving a whole book goes through `POST /bundles/import`. A character or lorebook request may carry a universe as `context`.
- **Lore entry artifact:** one entry `{key, spec}`, checked like a save. Its host is the lorebook that was open, of the library or of the open chat; the context carries the book's name and entry titles, and for a chat also its card. Finish creates the kept entries through the normal entry route, with a free title at the end of the book. A chat's book needs that chat to be open.
- **Greeting rewrite:** the greeting kind with `step.rewrite_greeting` in the context, the text to rewrite; the other greetings stay in the scenario's list. The draft holds exactly one greeting and replaces the original in the host draft on Finish; it is refused when the original changed after the request was made.
- **Merge targets:** universe replaces the shell (identity/tags/note/example/instructions/post_instructions); scenarios are appended with unique names; greeting targets the selected scenario's `greetings` (fills empty places first, then appends; or replaces the rewritten one); a lorebook appends to the universe's own lore (titles kept unique); a character joins the characters of the universe as a full sheet (name kept unique), or fills a character draft on a character host (name required); per-request accept/reject; the host draft owns all changes and host Save is its only write. A reviewed lorebook or character can also be saved as its own library entry, on the user's click.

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
- Generation never writes a chat row or library entity; the client writes through normal routes, on the user's Save; the only guided-owned write is an explicit profile template override.
- Error payloads distinguish validation failure, fit failure, provider failure, and malformed output; raw output is truncated and never trusted.
- Preview and card generation share one formatted host-context path; preview cannot drift from generation.
- Accepting one draft never waits for or cancels another; stale host draft disables Finish.
- One template/schema contract serves every kind, including character (no separate legacy system/user split).

## Failure modes

- Missing or blank template/schema -> `not_configured` (400); non-chat connection -> 400; fit failure -> 400 naming tokens/context; provider error -> 502; malformed or truncated output -> 422 `guided_invalid` with raw tail.
- Invalid card payload/unknown kind/bad override template or schema -> 400 validation before any action row/job; empty input, no greetings, duplicate names -> 400 before provider call.
- Output-cap truncation, provider stop, and malformed JSON are distinguishable; error details carry raw tail, finish reason, response id, truncation cause, and validation errors.
- Stale host draft after requests exist disables Finish until the host draft matches; closing a host keeps in-flight client session requests.
