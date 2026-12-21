# Design principles

## Purpose first

- Every page answers: what is this for, core concepts, who owns what, what must always hold, how it fails, what future work must fit.
- Existing code is reference, not source. Keep a structure only when it serves the purpose and ownership model; otherwise design the owner the system actually needs.
- Straightforward CRUD is implemented once from a standard pattern. Design effort goes to real invariants and flows (prompting, chat/turn flow, jobs/streaming, sync, config, auth, storage).

## Ownership and manager boundaries

- One aggregate, one owning manager; every write goes through it. Repositories are internal to the manager that owns the data; no module reaches around an owner.
- Boundary owners: `storage` is the only package importing `database/sql`; `httpapi` the only HTTP body decoder; `api` the only provider protocol speaker; `scroll` the only owner of prompt order/budgets; the auth/space managers the only owners of profile isolation.
- Lift shared mechanics into an extensible base (registry + handler contract + lifecycle + error mapping) so new families stay thin and declarative.
- One mechanism per concern: notification/invalidation, validation, patch merge, and HTTP error mapping each have exactly one implementation; per-transport codecs are distinct owners rather than duplicates (storage classifies DB errors, `api` parses upstream SSE, `httpapi` frames downstream SSE and maps errors to HTTP, durable-payload decoders live with their owning manager).
- Prerequisites are fixed at the owning layer. Never stub, emulate, or mount a second copy downstream.

## Change discipline

- Pre-1.0: rebuild or reset; do not carry legacy migrations or compatibility shapes. Version bumps make stale data fail loud.
- Root-cause fixes only: no symptom band-aids, no silent error swallowing, no partial migrations.
- When reality contradicts a design page, fix the page in the same change. When a flaw invalidates an upstream design, stop and reconcile before building on it.

## LLM chat is the product

- The product is an LLM roleplay/scenario chat program: features serve long-form card-driven chat (streaming, swipes/regenerate, branch/continue, party, lore/prompt/regex/commands, prefix reuse, multi-window workspace), not a generic CRUD or tool platform.
- Chat is a turn state machine owned by one manager; streams, jobs, and UI views are projections of that state. Prompt order is structural (fixed contributors + scoped blocks), and model/behavior settings live with the connection/profile, not a loose anchor table.
- Prompt assembly is a deterministic pipeline with explicit contributors, budgets, and future seams.
- The server is UI-agnostic: REST + modern HTTP streaming + a generic namespaced UI datastore + a generic static UI host.
- The UI never worries about sync or storage: one specialized layer (SharedWorker + Dexie + Pinia) owns transport, outbox, validation, and reactive read models; components only read models and enqueue intents.
- Reference point is SillyTavern-class roleplay chat (cards, greetings, swipes/regenerate/branch/continue, lorebook/author notes, prompt presets, connection profiles); we keep its product purpose and improve ownership, prefix reuse, and multi-window UX instead of copying its implementation.
- Prefix-first: prompt prefix reuse/cache keys are a first-class invariant of scroll; anything that changes prefix identity (connection switch, prompt/lore/scope edit, party scope) must be explicit, scope-correct, and safe mid-chat.
- Generalized insertion foundation: lorebook entries, character sheet blocks (description/notes/extra entries), and author/starred notes share one insertion spec (text, keywords/triggers, priority/order, surfaces/scope, transient/budget, ignore-budget, recursion) with per-variant defaults and hidden advanced overrides; instruction sets are structural instructions, not entries. `ignore_budget` is the force-into-context flag: high-importance entries are hard inserts exempt from the lore pool, append cap, and lore trimming, always count in `LB`/MCW, and are never silently dropped (MCW overage follows the rebuild/hard-error regimes); starred notes are pins + quick-create scratchpad entries over the same foundation (no arbitrary fixed cap).
- Party model: user and LLM party members are directly supported from character sheets; LLM members are second-class in turn management (they speak as stages/reactions beside the primary and never open or advance a turn); the party roster is chat-owned.
- Fire-and-forget commands: the regex/command system is the flexible deterministic non-blocking automation mechanism (slash commands, quick replies, response regex/action tags, generated commands); provider tool calling is at most a later optional adapter.
- Standard chat ergonomics belong to the product: streaming stays bottom-anchored while at the bottom and releases the lock when the user scrolls up; every surface exposes a clear close/back; light/dark covers the whole canvas; complexity is hidden by default but every setting stays reachable.
- Local-first by default: passwordless single-user setup is the default for local use; multi-user accounts/roles/admin exist for shared hosting, and modes switch both ways under one invariant (at least one active admin always exists).

## Documentation

- Design pages are present-tense contracts of purpose and ownership, not contracts of identifiers. Invariants are explicit; implementation detail stays local to the code.
- Page skeleton, size, and formatting rules: [AGENTS.md](AGENTS.md).

## Verification

- Ladder and test-value rules: [verification.md](verification.md).
