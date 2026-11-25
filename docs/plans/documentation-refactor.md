# Documentation restructure

**Status:** Partially landed 2026-11-24; archive hygiene, history retirement, and
index pruning 2026-11-25. New workstream (D-154); absorbs the doc-drift section
of [the archived source audit](../archive/audits/source-audit-2026-11-24.md)
and the former docs index.
Landed: Tier 1 `ARCHITECTURE.md`, the `docs/subsystems/` skeleton + index, the
`docs/archive/` read/write policy, and the `AGENTS.md` split (246 lines but
~182 KB of single-bullet subsystem prose → ~18 KB of rules, commands, and
links). Migrated pages carry `status: unverified extraction` until their
verification pass. `subsystems/configuration.md` is current after Plan 1 C0-C6.
2026-11-25 archive hygiene: resolved `D-###` rows moved to
`archive/deferred-resolved.md`; history before 2026-11-22 moved to
`archive/logs/2026-11-foundation.md`; the `import-export-and-naming` stub
deleted; and the legacy narratives (`systems`, `database`, `auth`, `routing`,
`agent-reference`, `scrollcache`) bannered with their canonical owner. History
retirement 2026-11-25: the active `docs/history.md` was closed and deleted;
checkpoints now go only to `archive/logs/YYYY-MM-DD.md`. A bounded LLM reference
history (maximum 20 entries, pruned at every checkpoint) is allowed only if
later needed. The nested `docs/plans/archive/` folder was removed and its record
moved to `archive/plans/2026-11-25.md`. Index pruning 2026-11-25: `docs/README.md`
was removed as duplicate/stale, the old 40-row deferred list was merged into
[PLAN.md](PLAN.md) under Unverified / old, and the 2026-11-24 source audit moved
to `archive/audits/`.
Remaining: per-page verification (9 pages `unverified extraction`), folding
the legacy narratives into their owners, guide/reference consolidation, an
automated link/index check, and archiving landed plans after their link
rewrites.
**Related:** [scoped-configuration.md](scoped-configuration.md) (config matrix),
[ui-system.md](ui-system.md) (component catalog),
[correctness-hardening.md](correctness-hardening.md).
**Re-review:** every existing doc claim is unverified until its inventory row is
reviewed against code. Do not treat an append-only history entry or a landed
plan as current behavior. The status header and newest dated landed entry
outrank older body tables and "remaining" lists; only an active `PLAN.md` item
authorizes work, and a stale note is corrected or archived rather than followed.

## Why

The docs are extensive but not reliably referenceable:

- `AGENTS.md` and `readme.md` carry subsystem prose that is restated in
  `docs/systems.md`, plans, deferred items, and history; the copies drift.
- `docs/history.md` was an append log used as a spec. A latest entry claimed
  guided fixed reserves were removed while the UI still printed 4,096/1,024.
  It is retired; checkpoints now live in `archive/logs/` and are never specs.
- Plans are left open after landing and keep being edited as if current.
- The same fact appears in a curated doc, a generated doc, and a plan with
  different wording; readers grep to decide which is true.
- The docs index missed the previous audit (11-23b) until this pass.
- Stale or dead material stays because deletion feels risky, so every reader
  pays for it.

The goal is **one current-state page per concept**, stable anchors, a clear
task map, and generated facts that are never hand-edited. History remains
history; plans remain proposals/records; current behavior lives in the
subsystem docs.

## Recommended adoption (token-budget aware)

Do **not** stage a single big-bang docs rewrite. Split it by value and by
dependency: the part that costs every session (AGENTS bloat, archive sprawl,
missing index, no read policy) starts now; the part that needs Plan 1's
vocabulary (the configuration page, Tier 2 verification passes) waits for
C0/C1. "Planning only" still means no page is rewritten without its inventory
row.

1. **Targeted canonical updates:** when a system/plan is touched, update its
   canonical page and fix the specific stale claim instead of appending another
   “update” section.
2. **Keep the index current:** new current pages and active plans go into
   `docs/subsystems/README.md` and `docs/plans/PLAN.md` immediately; audits are
   archived after promotion, and stale plans are marked absorbed/archived when
   their successor lands.

This plan is the target, not a request to rewrite every page now.

### Timing relative to Plan 1

Do the **structure now**, the **full Tier 1/Tier 2 rewrite after Plan 1 C0/C1**:

- **Now (low churn):** create the `ARCHITECTURE.md`/`docs/subsystems/` skeleton
  and index, add the archive no-read rule, extract `AGENTS.md`'s subsystem
  bullets into Tier 2 pages stamped `status: unverified`, and record the
  readme-as-conceptual stance. `AGENTS.md` is ~182 KB of mandatory per-session
  context; this is the cheapest large win available.
- **After Plan 1 C0/C1:** use the configuration owner matrix as
  `docs/subsystems/configuration.md`, then verify Tier 2 pages against code
  (upgrading `unverified` to `current`) and finish Tier 1. Writing configuration
  docs twice is the main cost this sequencing avoids.
- **Do not wait** for the full Plan 1 implementation (C2-C5) to fix AGENTS bloat,
  archive sprawl, or the missing index; those are cheap and reduce every later
  session's context cost.

## Principles

1. **One concept, one canonical page.** Other docs link, not restate.
2. **Current state vs history vs plan.** A doc declares its type and status at
   the top; landed plans stop being specs.
3. **Explain invariants and flows, not file inventories.** File paths are
   links/code maps, not prose copies.
4. **Generated facts stay generated.** Database/routes/defaults/tests/packages
   are never hand-copied.
5. **Stable references.** Anchor IDs, owner names, and decision IDs survive
   edits; avoid “see above” and append-only restatements.
6. **Delete or archive aggressively.** This software is unreleased; a stale doc
   is worse than no doc. Git history retains removed material.
7. **Docs are checked.** Link/index/component/config coverage checks run with
   the existing docs command or a small script.

## Target information architecture (three strict tiers)

The reference docs use three tiers. Operational/task docs are deliberately
outside the tiers; they are not architecture references.

```text
ARCHITECTURE.md                 Tier 1: <300-line canonical map
docs/
  subsystems/                   Tier 2: focused current-state references
    README.md                   index: owner, scope, status
    configuration.md            scopes/seeds/owners (from Plan 1 C0)
    data.md                     SQLite tiers/schema/migrations
    security.md                 auth/sessions/attestation
    chat.md                     sessions/turns/drafts/branch/search
    prompting.md                Scroll/contributors/lore/macros/party
    generation.md               jobs/pools/streaming/images/textgen
    libraries.md                universes/characters/lorebooks/promptbook
    ui.md                       WebUI architecture, Lit, components/theming
  guides/                       operational: setup/deploy/backup/testing/sharing
  reference/                    generated-fact links + curated caveats
  plans/                        active work only; archive when landed
  generated/                    machine facts (never edit)
  archive/                      Tier 3: never read unless explicitly asked
    README.md                   archive policy/index
    legacy-patches.md           old patch notes/superseded decisions
    audits/                     historical audit evidence
    plans/                      landed plans
readme.md                       conceptual product/user overview
AGENTS.md                       short operating rules + links (not a subsystem spec)
```

- **Tier 1 `ARCHITECTURE.md`**: packages, dependency direction, storage tiers,
  request lifecycle, WebUI/companion boundaries, and the canonical links. Dense
  tables and paths; target under 300 lines. It must not become a second
  subsystem reference.
- **Tier 2 `docs/subsystems/`**: current implementation details, invariants,
  failure modes, code-map symbols, tests, and change checklist. One page per
  subsystem, owned and linked from the index.
- **Tier 3 `docs/archive/`**: historical patch notes, superseded designs, old
  audits, and landed plans. It is evidence, never current behavior.

**Readme stance:** `readme.md` is the forward-facing conceptual/product document.
It may describe intent and broad architecture, but is **not** the primary
implementation reference. When it drifts, canonical behavior stays in
`ARCHITECTURE.md`/`docs/subsystems/`; update readme manually when convenient.

**AGENTS stance:** `AGENTS.md` is not a subsystem document. It keeps working
rules, commands, environment quirks, and links. Subsystem prose moves to Tier 2;
the ownership/reuse rules stay because agents need them on every task.

Existing filenames can stay as redirects during migration. Do not mass-rename
and rewrite in one commit; migrate one concept at a time.

## Canonical ownership (proposed)

| Topic | Canonical page | Must not be restated in |
|---|---|---|
| Package/dependency rules, request lifecycle | `ARCHITECTURE.md` | AGENTS subsystem prose, plans |
| SQLite tiers/schema/migrations | `docs/subsystems/data.md` + generated database | history, plans, readme |
| Configuration scopes/seed model/owner matrix | `docs/subsystems/configuration.md` | AGENTS, defaults docs, feature docs |
| Auth/session/security | `docs/subsystems/security.md` | AGENTS, auth plan |
| Prompt composition/Scroll/lore/macros | `docs/subsystems/prompting.md` | plans after landing, history |
| Chat sessions/turns/drafts/branch/search | `docs/subsystems/chat.md` | history, route docs |
| Jobs/pools/streaming/images | `docs/subsystems/generation.md` | history, plans |
| Universe/character/lore/promptbook libraries | `docs/subsystems/libraries.md` | readme, history |
| UI components/tokens/theming | `docs/subsystems/ui.md` + `docs/ui-components.md`/`theming.md` | screen comments, plans |
| Routes/DB/defaults/tests/packages | `generated/*` | hand-written copies |
| Active work | `plans/*.md` + deferred | history |
| Historical evidence and superseded designs | `docs/archive/*` | never current behavior |

## Document template

Each canonical page starts with:

```text
# <Concept>
Status: current | plan | history | generated
Owner: <subsystem/package>
Scope: <what this page owns>
Invariants: <3-8 bullets that must remain true>
Related: <links>
```

Then:

- **Mental model** — the smallest explanation that lets a reader predict
  behavior.
- **Owners and storage** — where values live and the inheritance order (link to
  the config matrix for details).
- **Flow** — request/response or user flow, with the one or two seams that
  matter.
- **Failure modes** — what can go wrong and the code classification.
- **Code map** — stable symbol/package references, not line-number copies.
- **Tests** — which tests pin the invariants (link generated tests).
- **Change checklist** — what else must change when this invariant moves.

Keep append-only “update 2026-…” sections out of current pages; put transient
checkpoints in `archive/logs/YYYY-MM-DD.md` and durable decisions in the owning
subsystem page.

## Archive policy (Tier 3)

`docs/archive/` is evidence, not a reference. Add this rule to `AGENTS.md` and
the archive README:

> **Never read or search `docs/archive/` unless the user explicitly instructs
> it, or a task explicitly needs historical evidence (for example a regression
> investigation or a superseded-design question). Archive content is never
> current behavior. When documentation changes, replace outdated specs in
> `ARCHITECTURE.md` or `docs/subsystems/` in place — never append patch logs to
> a current page.**

- One `legacy-patches.md` is acceptable as a historical dump, but it must not
  become another append log for current work. Current changes go to the owning
  subsystem page or a plan, not the archive.
- Landed plans move to `docs/archive/plans/` after their invariants are
  extracted; do not leave them editable in `docs/plans/`.
- Audits move to `docs/archive/audits/` after their findings are promoted or
  closed; they remain evidence, not specs.
- `docs/archive/README.md` lists what is there and restates the no-read rule.

## Verification against current code

“Verify against Go doc output” means a repeatable check, not a vibe:

- Use `go doc`, `go list`, `docs/generated/packages.md`,
  `docs/generated/routes.md`, `docs/generated/database.md`,
  `docs/generated/defaults.md`, and `docs/generated/api-requests.md` as the
  factual baseline.
- Every Tier 1/Tier 2 claim names the owning symbol/package or generated
  section. Prefer stable symbols over line numbers.
- A page is **current** only after its claims are checked against the code at
  migration time; a statement copied from a landed plan is not evidence.
- The verification pass records unresolved discrepancies as findings; do not
  hide them behind “legacy” wording.
- Generated facts stay generated; curated pages add intent, invariants, failure
  modes, and cross-links, not copies of route/schema tables.

## Migration phases

### D0. Inventory every doc (read-only)

Build a table: path, type (current/plan/history/generated), owner, status
(accurate/stale/duplicate/obsolete), merge/archive target, re-review note.
Include `readme.md`, `AGENTS.md`, `docs/**/*.md`, and the top-level companion
README. This is also where every finding in the audit gets a doc home.

### D1. Freeze the architecture and config vocabulary

**Split by timing:** skeleton + guardrails now; the config page waits for
Plan 1 C0.

Now:

- Create `ARCHITECTURE.md` (Tier 1, under 300 lines) and the
  `docs/subsystems/README.md` index with one row per planned page
  (owner/scope/status), pointing at existing pages until they are migrated.
- Create `docs/archive/README.md` with the no-read rule and move the existing
  historical audits/landed plans behind it.
- Slim `AGENTS.md` to rules, commands, environment, and links; subsystem prose
  moves to Tier 2, not deleted outright.
- Record the `readme.md` stance (conceptual, non-authoritative).

After Plan 1 C0:

- Write `docs/subsystems/configuration.md` from the owner matrix. Do not write
  a placeholder page now; a second config description is the cost this
  sequencing avoids.
- Write `docs/subsystems/data.md` (storage tiers, schema ownership, migration
  append-only rule) from `storage/schema.go` + `generated/database.md`.
- Move cross-cutting invariants (one owner, seeds, component reuse, prompt
  order, stream semantics) into the owning Tier 1/2 page. Superseded decisions
  go to `docs/archive/legacy-patches.md`, not a live decision log.

#### AGENTS.md extraction map (the reason to start now)

`AGENTS.md` is 246 lines but ~182 KB: a handful of single bullets carry whole
subsystems (`WebUI` is one 46 KB line, `Character system` 13 KB, `Chat session
manager` 11 KB). Every session pays that as mandatory context. Splitting it is
mechanical and does not require verifying every claim first, provided each
extracted page is stamped `status: unverified` until its verification pass.

| AGENTS.md content | Destination |
|---|---|
| Working rules (preplan, reuse, one owner, ask-first), release status, commands, environment quirks | stays in `AGENTS.md` |
| Package split, directory layout, server file layout, static hosting | `ARCHITECTURE.md` |
| SQLite driver/pragmas, lazy close, schema versions, migrations, backup/restore | `docs/subsystems/data.md` |
| API abstraction, protocol registry, tokenizer, secrets, model catalog, connection predicates | `docs/subsystems/providers.md` |
| Bootstrap config split, profile defaults/seeds, scopes, `/defaults` contract | `docs/subsystems/configuration.md` (after Plan 1 C0) |
| Universe cards, characters, promptbook, quick replies, lorebooks, entity galleries, import/naming | `docs/subsystems/libraries.md` |
| Chat manager, turns, drafts, branch, search, commands/actions, reply pipeline | `docs/subsystems/chat.md` |
| Jobs, pools, SSE, image generation, textgen, party/universe generation | `docs/subsystems/generation.md` |
| Scroll, contributors, budget, macros, regex, compression | `docs/subsystems/prompting.md` |
| httpapi routes/errors/middleware, auth, spaces, sessions/attestation | `docs/subsystems/security.md` + `ARCHITECTURE.md` |
| WebUI structure, state modules, component catalog, theming, mobile | `docs/subsystems/ui.md` |

Two subsystems have no Tier 2 home yet and get one here: `providers.md` (was
split across api/tokenizer/secrets/modelinfo) and an explicit home for
compression, which today is described in three places (AGENTS, `systems.md`,
`testing.md`); it belongs in `prompting.md`.

`AGENTS.md` target: under ~40 KB, containing only rules, commands, environment,
and links. Anything an agent needs *only when touching that subsystem* moves out.

### D2. Rewrite the highest-traffic systems

- `docs/subsystems/prompting.md`: Scroll contributors/order, budget, lore,
  macros, party/universe prompts, `<preplan>`/actions. The current
  `docs/systems.md` and `docs/scrollcache.md` material is the source; merge
  duplicates, then leave a redirect stub.
- `docs/subsystems/chat.md`: sessions/turns/drafts/branch/search/compression
  leases.
- `docs/subsystems/generation.md`: jobs/pools/streaming/SSE/images/textgen/
  failure codes.
- `docs/subsystems/libraries.md`: universes/characters/lorebooks/promptbook/
  quick replies/sharing (link `sharing.md` rather than restating).
- `docs/subsystems/ui.md` + update `ui-components.md`/`theming.md` from Plan 2.

### D3. Guides and reference

- Convert setup/deploy/backup/testing/sharing into task guides with copyable
  commands and one canonical command table.
- Replace hand-written route/schema/default/test lists with links to
  `docs/generated/*`; keep curated caveats only.
- Add a "start here" task map to `docs/subsystems/README.md`:
  “change a prompt” → prompting; “add a setting” → config; “add a component” →
  ui; “debug a reply” → generation/chat; “add a route” → routes/generated.

### D4. Archive and delete

- Landed plans move to `docs/archive/plans/` after their invariants are
  extracted into Tier 2; do not leave them editable in `docs/plans/`.
- Audits move to `docs/archive/audits/` once their findings are promoted or
  closed. They stay evidence, never specs.
- Superseded designs and old patch notes go to
  `docs/archive/legacy-patches.md`. It is a historical dump, not an append log
  for current work.
- Remove superseded pages and duplicate append sections. Prefer deletion over a
  “legacy” page; git history keeps it.
- Keep chronology out of the active docs: compact checkpoints go to
  `docs/archive/logs/YYYY-MM-DD.md`; current behavior stays in Tier 2.

### D5. Docs QA

- Link checker for relative links and anchors.
- Index check: every curated doc is listed in `docs/subsystems/README.md`;
  every active plan is in `docs/plans/PLAN.md`.
- Component check: every `components/ui/*` component is in
  `docs/ui-components.md` and the UI kit (or explicitly internal).
- Config check: every config key in the owner matrix has a scope/owner (Plan 1
  C0).
- Stale-claim check (conservative): fail on known removed terms or duplicate
  canonical headings? Start with a manual review checklist, not a brittle
  semantic linter.
- Keep `scripts/docs -Check` for generated output; add the new checks to
  `scripts/check` if they are deterministic.

### D6. Maintenance rule

- A behavior/invariant change updates its canonical page in the same change.
- A new feature gets a plan; its invariants move to the subsystem page when
  landed, and the plan moves to `docs/archive/plans/`.
- **Replace, never append.** Do not add “update …” prose to a current page;
  amend the claim in place or record the new decision in the owning subsystem.
- Never read or search `docs/archive/` without explicit instruction.
- No new doc without a place in the index and a named owner.

## Inventory candidates (re-review)

These are the highest-value duplicates/append targets found by the audit; the
D0 inventory will confirm:

- `readme.md` + `AGENTS.md` + `docs/systems.md` + `docs/agent-reference.md`
  overlap on packages, flows, commands, and conventions.
- `docs/history.md` was the largest append log and contained claims that were no
  longer true (guided reserves, menu order, state notes). It was deleted on
  2026-11-25; git history keeps it.
- `docs/plans/` contains landed plans still read as current
  (`foundation-replan`, `foundation-hardening`, `refactors`,
  `profile-definitions`, `guided-*`, `scroll-*`).
- The former `docs/deferred.md` mixed resolved history, active work, and future
  ideas; on 2026-11-25 its 40 open rows moved into the Unverified / old section
  of `docs/plans/PLAN.md` and the file was deleted.
- `docs/source-audit-*` are useful evidence but not current behavior; link them
  from plans, do not treat them as specs.
- `docs/generated/*` is trustworthy; curated copies of its facts are not.

## Findings assigned

| Audit IDs | Workstream |
|---|---|
| `D-208` | D0/D5 (index and stale-claim fixes) |
| Doc-drift table (`/defaults`, guided reserves, UI tabs/modals, capability, fallback, `<state>`) | D0/D2 (each claim goes to its canonical page or is removed) |
| `D-201`, `CO-05`, `B-205` | D1 config page and `/defaults` contract |
| `R-202..R-205`, `D-207` | D2 UI page (with Plan 2) |
| `B-203`, `B-210`, `B-211` | D2 UI text/labels |

## Re-review questions

1. Is `docs/systems.md` split into the proposed system pages, or kept as one
   page with anchors? Splitting is cleaner but creates migration churn.
2. Do we keep `history.md` as a single chronological log? No — retired and
   deleted 2026-11-25. Behavior invariants live in Tier 2, superseded decisions
   go to `docs/archive/legacy-patches.md`, and checkpoints go to daily
   `docs/archive/logs/YYYY-MM-DD.md` entries. A bounded LLM reference history is
   allowed only if needed: last 20 entries maximum, pruned every checkpoint.
3. Which landed plans are still cited as current and must be archived first?
4. The deferred list no longer keeps resolved rows: open/unverified rows live
   in `PLAN.md`, and resolved rows already moved to
   `docs/archive/deferred-resolved.md`.
5. What counts as “useless” documentation: superseded designs, file
   inventories, duplicate prose, or anything not linked from the index? Define
   the deletion rule in D1.
6. Are generated docs enough for routes/DB/defaults, or do we need curated
   annotations per section? Prefer generated facts + a short caveat list.
7. Do we add a docs link check to `scripts/check` now, or keep it a separate
   command until the migration is stable?

## Acceptance criteria

- `docs/subsystems/README.md` is the curated-doc index and every curated doc
  has one canonical home; the former `docs/README.md` is gone.
- `AGENTS.md`/`readme.md` are slim and link to canonical pages instead of
  restating subsystem detail.
- Every active plan is listed; landed plans are archived after extraction.
- The config matrix, UI catalog, prompt/Scroll, chat, generation, and security
  pages are current and owner-named.
- Generated docs are never hand-copied.
- The known doc drifts are fixed or recorded as current open findings.
- A reader can answer “where does this value/flow/component live?” from the
  index without grep, and the answer names the code symbols/tests.
