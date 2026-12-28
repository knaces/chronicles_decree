# Chronicles Decree (ScrollCache Engine)

Long-form narrative scenario chat platform: a local-first LLM roleplay/chat program akin to Sillytavern (Go API server + static UI host, optional Node.js compression sidecar, browser UI) with a flexible multi-window UI.

**Purpose:** long-form LLM chat built on better cards and a first-class prompt prefix: a scope-agnostic `universe` card (composable instruction anchor, micro to macro) with selectable `scenario` overlays (each carrying its own `greetings`), scoped lorebook/prompt/regex/commands, a secondary party cast, and one shared sync layer for multi-window use. Deliberate collapses: structural prompt order instead of loose anchor tables; model/behavior settings live with the connection/profile alongside the model; one scoping vocabulary across cards, promptbook, regex, lore, and surfaces.

This folder is the clean-room rebuild. Design pages define purpose, ownership, and invariants; code follows the design, never the reverse.

## Core product aspects (keep these true)

- **Universe cards, micro to macro:** one universe card defines a single NPC/event or a full world simulation through instruction sets/post instructions, scenarios/greetings, bundled characters, lorebook, regex, and gallery; character sheets are reusable cast/persona entities.
- **Card extensions (extension store):** cards declare tracked-data definitions; commands/regex extraction updates chat-scoped records keyed `(ext_uid, namespace, entry)` with timestamps/revisions; current state re-injects as a volatile tail block (never history or cached prefix) and displays via a generic table or trusted UI renderers; the store is a low-criticality sandbox that cannot touch core data.
- **Scoped prompting and first-class prefix cache:** blocks filter by surface (`user`, `party`, `universe`) with promptbook/regex/lore scopes and planned lore `surfaces`; ordering is structural (fixed contributors + scoped blocks, no loose anchors); the scroll engine owns profiles, scope IDs, budgets, prefix/prompt-cache keys, and per-entry response chains (party members get distinct scope IDs while sharing the prefix).
- **Generalized insertion foundation:** lorebook entries, character sheet blocks (description/notes/extra entries), and author/starred entries share one insertion spec (triggers, priority/order, surfaces, transient/budget, ignore-budget force-include, recursion) with per-variant defaults and hidden advanced overrides; instruction sets stay structural instructions. An entry flagged `ignore_budget` is forced into context (hard insert: exempt from the lore pool, append cap, and lore trimming, always counted in `LB`/MCW, never silently dropped; MCW overage follows the rebuild/hard-error regimes).
- **Secondary party:** chat roster of user and LLM members; in a narrative chat LLM members speak as stages beside the primary, trigger universe reactions, and never open or advance a turn; in a free-form party user and members are equals.
- **LLM chat loop:** committed rows + derived turns; queued actions per owner (one active generation action at a time; UI outbox mirrors the server action queue; cancel is an action type); streaming is provisional until commit; stop keeps written text without a marker; variants/regenerate/continue/branch/edit/delete/move are guarded operations; resync from rows.
- **Fire-and-forget commands:** the regex/command system (slash commands, quick replies, response regex/action tags, generated commands) is the flexible deterministic non-blocking automation mechanism replacing tool calling; provider tool calling is a later optional adapter, not the mechanism.
- **Chat ergonomics:** standard chat-LLM behavior: stream stays bottom-anchored while at the bottom and releases the lock when scrolling up; every surface has a clear close/back; light/dark covers the full canvas.
- **Flexible multi-window UI:** every surface has one definition and can run in a rail/panel, overlay, page, or its own real browser window for multi-monitor use; windows are peers over one sync layer (shared client DB + outbox queue, liveQuery reactivity); views can always rebuild from REST snapshots and deltas are materialized once in that layer as documents (rows, live turn, jobs; events are mutation notifications, not a view log); complexity is hidden by default but every configuration stays reachable.
- **Local-first by default:** passwordless single-user setup is the default; multi-user accounts/roles/admin exist for shared hosting, and modes switch both ways under one invariant (at least one active admin always exists).

## Map

| Path | What lives here | Read first |
|---|---|---|
| `server/` | Go API server: REST, LLM streaming, generic UI datastore, static UI host; shipped defaults in `server/defaults/` | [server/AGENTS.md](server/AGENTS.md) |
| `ui/` | UI projects container (independent projects like companion); primary project `ui/nuxtui/` (Nuxt UI v4 + Tailwind v4 + Pinia/Dexie sync); each builds a theme folder | [ui/AGENTS.md](ui/AGENTS.md) |
| `companion/` | Optional Node.js compression sidecar | [companion/AGENTS.md](companion/AGENTS.md) |
| `scripts/` | Root orchestration/release scripts (project builds live inside each project) | [scripts/AGENTS.md](scripts/AGENTS.md) |
| `packaging/` | Installer/container/release assets | [packaging/AGENTS.md](packaging/AGENTS.md) |
| `docs/` | Cross-cutting architecture, design rules, glossary, roadmap | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |

`ui/` is a container of independent UI projects (primary project `ui/nuxtui/`, served at `/`), separate projects like `companion/`: the server is UI-agnostic (REST + streaming + generic UI-state datastore + generic static host for theme folders). Additional UI projects (e.g. refactors, mobile, legacy, alternate designs) live as `ui/<theme>/` siblings and share only the API contract; the primary project is served at `/`, others at `/<theme>/` by config. `build/` and `dist/` are generated output folders (gitignored); intermediates stay project-local (`server/build/`, `ui/nuxtui/dist/`) and root `dist/` holds completed packages only.

## Rules that apply everywhere

- **Purpose before code:** each design page states what the aspect is for, who owns each concern, what is guaranteed, and how it fails. If code and design disagree, reconcile the design page first.
- **One owner per concern:** one module writes each aggregate; no second writer, no seam emulation, no copied helper. Extend or fix the owner.
- **Complexity stays local:** shared mechanics live in a base/manager layer; variants stay thin.
- **Project ownership:** each project/folder owns its docs, dependencies/lockfile, build/test scripts, and internal tooling; root `scripts/`, root docs, and release/packaging only orchestrate and assemble. Load project docs/build instructions only when working in that project.
- **Pre-1.0:** no compatibility shims or legacy paths. Change the shape and bump the version to fail loud.
- **Future plans are inputs:** each aspect page lists the planned features its seams must accept without redesign; see [docs/plans/](docs/plans/).
- **Verification ladder:** types/vet -> scoped unit/API tests -> minimal browser smoke. Broad E2E/parity/baseline suites are not part of the loop; see [docs/verification.md](docs/verification.md).
- **Docs:** a change in behavior updates its design page in the same commit; product decisions and reasons are in [docs/DESIGN.md](docs/DESIGN.md); present tense, ASCII, concise, linked not duplicated; standards in [docs/AGENTS.md](docs/AGENTS.md). Folder rules live in each folder's `AGENTS.md`.
