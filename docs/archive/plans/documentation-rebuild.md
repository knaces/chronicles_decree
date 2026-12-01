# Documentation rebuild

> **Status:** archived 2026-12-01. Landed record: frozen history, not current
> behavior. Any `Remaining`, `Open questions`, `Gaps`, unchecked box, or
> deferred list below is closed or carried in [PLAN.md](../../plans/PLAN.md);
> never read it as pending work.

**Status:** closed 2026-12-01; P0-P6 delivered. Baseline tag
`docs-rebuild-baseline` marks the pre-migration commit. In-flight code work is
untouched and stays uncommitted; all phases below are docs-only.
**Scope:** archive the three existing doc generations, rebuild the present surface
to the global documentation contract, reclaim the future surface, add enforcement.
**Supersedes:** `docs/archive/plans/documentation-refactor.md` (partial
landing mixed with history), D-154.
**Locked decisions:** ARCHITECTURE moves to `docs/ARCHITECTURE.md`; operational
topics route by function (commands -> root `AGENTS.md`, invariants ->
`docs/ARCHITECTURE.md` or owning subsystem, procedures -> `scripts/`, scratch ->
gitignored paths); one temporary `docs/legacy/verification.md` held reverification
work through P6.

## Problem

- Three generations coexist: flat narratives (`docs/*.md`), an `AGENTS.md`
  extraction generation (`docs/legacy/subsystems/`), and a half-built spec
  generation (`docs/subsystems/`). Only two spec pages exist; seven are redirect
  stubs and eight are unverified prose dumps.
- The extraction generation violates every formatting rule: single lines up to
  12,786 characters, prose tours, no skeleton, no status.
- Present pages exceed the new caps: `ARCHITECTURE.md` 164 lines,
  `docs/subsystems/configuration.md` 445, `docs/subsystems/ui.md` >80 with status
  `partly verified` (not a valid enum value).
- The future surface is a record pile: 35 plan files, most landed/closed, plus a
  `PLAN.md` with four sections and a 40-row detail table duplicating Active items.
- Past and present leak into each other: `README.md` and
  `docs/subsystems/README.md` link legacy narratives; present pages link
  `docs/archive/`; `docs/legacy/` is a fourth undocumented tier.
- Code enforces docs paths: `server/cmd/docsgen/uicatalog.go` reads
  `docs/ui-components.md`, and `server/cmd/docsgen/main.go` emits a link to
  `docs/temporary-code.md`. Moving either doc without the generator breaks
  `scripts/check.ps1`.
- ~60 non-archive doc files contain non-ASCII bytes; the contract requires 7-bit
  ASCII.
- No `.rgignore`; `docs/archive/` and `docs/changelog/` are not excluded from
  searches. `docs/changelog/` is empty and the rotate script sits at
  `docs/scripts/rotate-changelogs.ps1`, not the rule path `scripts/`.
- Only one `AGENTS.md` exists (repo root); no high-risk code directory has its
  <=20-line tripwire file.

## Target tree

```text
docs/
  ARCHITECTURE.md              present: overall, <=80 lines
  subsystems/
    <subsystem>.md             present: subsystem, <=80 lines, fixed skeleton
    <subsystem>-<part>.md      present: split page, <=80 lines
  generated/                   machine facts, never hand-edited
  plans/
    PLAN.md                    future: Active + Deferred only
    <topic>.md                 future: open work only
  changelog/
    YYYY-MM-DD.md              past: one line per item, rotate keep 5
  archive/
    README.md                  past: policy + archive index
    MANIFEST.md                past: retired-path map
    legacy-2026-11/            past: frozen pre-rebuild snapshot
    plans/ audits/ logs/ ...   past: existing evidence
```

- `docs/subsystems/README.md` is deleted; the subsystem table in
  `docs/ARCHITECTURE.md` is the only index.
- No redirect stubs. The archive manifest maps old paths; git history keeps the
  rest.
- `readme.md` stays at repo root: conceptual product overview only, not a spec.

## Present internal scopes

| Scope | Owner | Holds | Must not hold |
|---|---|---|---|
| Overall | `docs/ARCHITECTURE.md` | topology, dependency direction, storage tiers, config scope chain, request lifecycle, global writer/reader ownership, subsystem table | per-feature flows, per-package detail, prompt order |
| Subsystem | `docs/subsystems/<subsystem>.md` | one contract: Status, Scope, Owners, framing (<=3 lines), Precedence, Ownership table, Invariants, Interface, Failure modes | history, plans, file inventories, generated copies |
| Local code | `<base_src>/<subsystem>/AGENTS.md`, code comments | tripwires at edit sites: lock rules, order contracts, one-owner traps | subsystem overviews, commands |
| Future | `docs/plans/` | authorized work and open leads | landed records, checklists with checked boxes, dates, logs |
| Past | `docs/changelog/`, `docs/archive/` | one-line checkpoints, frozen evidence | anything read as current |

Placement rule: a fact lives at the narrowest scope that can enforce it; broader
scopes link, never restate.

## Topic routing (map by function)

| Topic | Function | Destination |
|---|---|---|
| Commands, env, toolchain, npm/Go quirks | procedure | root `AGENTS.md` |
| Build/package/deploy procedure | procedure | `scripts/build.ps1`, `scripts/build.sh`, `scripts/check.ps1`, `scripts/docs.ps1` |
| Backup/restore procedure | procedure | `scripts/backup.ps1`, `scripts/backup.sh` + `data.md` invariants |
| E2E smoke procedure | procedure | `scripts/e2e/run.ps1`, `run.sh` |
| Schema/build/bundle version policy | contract | `docs/ARCHITECTURE.md` + `data.md` (schema) + `libraries-sharing.md` (bundle) |
| Token/pull-window performance invariants | contract | `chat.md` (pull windows) + `prompting-scroll.md` (budgets) |
| Sharing bundle format | contract | `libraries-sharing.md` |
| Temporary-code marker policy | contract | `docs/ARCHITECTURE.md` invariant + `docs/generated/temporary-code.md` |
| Test layers/floors | contract | `AGENTS.md` commands + `server/cmd/covercheck` + `docs/generated/tests.md` |
| Theming tokens | contract | `ui-styling.md` |
| Component catalog | fact | `docs/generated/ui-components.md` (generated) |
| Scratch notes | none | gitignored path; never durable `docs/` |

## Vetting inventory

Verdicts: `keep` (already compliant), `rewrite`, `split`, `move`, `archive`,
`delete`, `generate`.

### Present candidates

| Path | State | Verdict | Action |
|---|---|---|---|
| `ARCHITECTURE.md` | 164 lines, over cap | rewrite + move | `docs/ARCHITECTURE.md` <=80; prompt/lore/scroll detail moves to `prompting-*` |
| `docs/subsystems/configuration.md` | 445 lines, mixed `unverified` verdicts inside a `current` page | rewrite + split | `configuration.md` (model/precedence/seeds) + `configuration-owners.md` (matrix) |
| `docs/subsystems/ui.md` | >80 lines, status `partly verified` | rewrite + split | `ui.md` + `ui-styling.md`; catalog generated |
| `docs/subsystems/README.md` | duplicate index + status legend | delete | index owned by `docs/ARCHITECTURE.md` |
| `docs/subsystems/{chat,data,generation,http,libraries,prompting,providers,security}.md` | 4-line redirect stubs | delete | archive manifest keeps old paths |
| `AGENTS.md` | 18 lines, commands/rules only | keep | pointer edits only; approval-gated |
| `readme.md` | conceptual + spec tables + design flow | rewrite | product overview + 3 links; remove prompt order, version/deploy sections, dated note |

### Flat docs

| Path | Verdict | Destination |
|---|---|---|
| `docs/systems.md` (96 KB, 1374 lines) | archive | ledger harvest -> every subsystem page |
| `docs/scrollcache.md` | archive | `prompting-scroll.md` |
| `docs/database.md` | archive | `data.md` |
| `docs/auth.md` | archive | `security.md` |
| `docs/routing.md` | archive | `http.md` |
| `docs/agent-reference.md` | archive | commands -> `AGENTS.md`; change guide -> dir `AGENTS.md` |
| `docs/ui-components.md` | move + generate | `docs/generated/ui-components.md`; update `docsgen` + tests |
| `docs/theming.md` | archive | `ui-styling.md` |
| `docs/testing.md` | archive | commands -> `AGENTS.md`; floors -> `covercheck`; facts -> `generated/tests.md` |
| `docs/versioning.md` | archive | `ARCHITECTURE.md` policy + `data.md` + `libraries-sharing.md` |
| `docs/sharing.md` | archive | `libraries-sharing.md` |
| `docs/deploy.md` | archive | procedure -> scripts; runtime layout -> `ARCHITECTURE.md` |
| `docs/performance.md` | archive | `chat.md` pull windows + `prompting-scroll.md` |
| `docs/temporary-code.md` | move + update generator | policy -> `ARCHITECTURE.md`; registry link updated in `docsgen` |
| `docs/scratchpad.md` | delete | durable notes -> plan/changelog; else gitignored |

### Extraction generation

| Path | Verdict | Action |
|---|---|---|
| `docs/legacy/subsystems/*.md` (8 files, 3-36 KB) | archive | move -> `docs/archive/legacy-2026-11/extractions/`; harvest via ledger only |
| `docs/subsystems/*.md` redirect stubs | delete | covered above |

### Plans (35 topic files + PLAN.md)

| Disposition | Plans |
|---|---|
| Archive after invariant extraction | context-screen, correctness-hardening, data-structure, debugging-improvements, entity-images, entity-imagine-async, foundation-hardening, foundation-replan, guided-scenario, guided-scopes, guided-stepper, history-search, identity-and-sharing, instruct-grouping, llm-instruction-parse, macros, party-generation, profile-definitions, promptbook-post-instructions, quick-replies, refactors, roadmap, scoped-configuration, scroll-budget, scrollcache-identity, server-seams, stream-actions-and-db, stream-fault-handling, ui-picker, ui-system, config-ownership |
| Keep open (trim to open work) | image-history-editing, tts; stabilize-new-core archived at P5 (O5) |
| Supersede + archive | documentation-refactor |
| Rewrite | PLAN.md (Active + Deferred only) |

Open remainders inside archived plans (D-052, D-083, D-088, D-110, D-111, D-112,
D-113, D-116, D-121, D-124, D-127, D-134, D-135, D-138, D-140, D-141, D-143,
D-144, D-151, D-153, D-157, D-158) move to a topic file or stay as one-line
Deferred leads before the plan is archived.

### Machine and past

| Path | Verdict | Action |
|---|---|---|
| `docs/generated/*` | keep | regenerate only; never edit |
| `docs/archive/*` | keep | rewrite `README.md` as manifest; add `legacy-2026-11/` |
| `docs/changelog/` | create | first entry at P0 close; rotate keep 5 |
| `docs/scripts/rotate-changelogs.ps1` | move | `scripts/rotate-changelogs.ps1` (rule path) |
| `.rgignore` | create | `docs/archive/`, `docs/changelog/` |

## Subsystem page plan

| Page | Owns | Primary code | Declared split |
|---|---|---|---|
| `data.md` | tiers, handle lifecycle, migrations, snapshots/restore | `storage`, `space`, `backup` | `data-migrations.md` |
| `configuration.md` | scope chain, precedence, seeds, materialization | `defaults`, `user`, `chatsettings`, `sparse`, `seed` | `configuration-owners.md` (matrix) |
| `providers.md` | API rows, connections, protocols, transport, secrets, tokenizer, model catalog | `api`, `tokenizer`, `secrets`, `modelinfo` | `providers-connections.md` |
| `http.md` | middleware, decode/errors, route families, static, SSE transport | `httpapi`, `apperr` | none |
| `security.md` | auth modes, sessions/rotation, profile spaces, admin | `auth`, `bootstrap` | none |
| `chat.md` | sessions, turns, drafts/groups, settings, branch, search, commands | `chat`, `chatsettings`, `storage/chatlog` | `chat-reply.md`, `chat-drafts.md` |
| `generation.md` | jobs, pools, SSE events, image, media, textgen, tts | `chat/jobs*`, `chat/pools`, `image`, `media`, `tts` | `generation-images.md` |
| `prompting.md` | contributor order, payload contract, macros, regex, actions | `scroll`, `macros`, `regex`, `action` | `prompting-scroll.md`, `prompting-lore.md` |
| `libraries.md` | universe/scenario/greeting, characters, lorebook homes, promptbook, quick replies, entity media, import/naming | `universe`, `character`, `lorebooks`, `lorebookmgr`, `promptbook`, `quickreplies`, `imageasset`, `entitymedia`, `library`, `identity`, `bundle` | `libraries-sharing.md` |
| `guided.md` | scope kinds, templates, schema validation, stepper contract | `guided`, `defaults/defines` | none |
| `ui.md` | shell, routing, state modules, child windows, API client | `webui/app/src` | `ui-styling.md`, generated catalog |

Coverage rule: every `server/src/*` package is named in exactly one page
`Owners` line. Wiring-only packages (`main`, `notify`) are named in
`ARCHITECTURE.md`.

## Harvest rubric

Take only:

- Hard contracts: order, precedence, ownership, atomicity.
- Non-obvious design choices and their trade-off.
- Load-bearing quirks that break if changed.
- Common failure traps and their code classification.
- 1-3 line conceptual framing where code is abstruse.

Drop: prose tours, file inventories, line numbers, chronology, dated notes,
duplicated generated facts, test counts, resolved decisions, and anything already
owned by code or `docs/generated/`.

Candidate decision classes to reverify (not facts until checked):

- Contributor order is a cache contract; the list is never sorted.
- Scroll budget arithmetic, rebuild triggers, and identity-cache lifetime.
- Lore trigger precedence and transient re-roll semantics.
- Per-chat striped lock; never held across provider calls; one transaction per
  logical mutation.
- One sparse-patch merge for profile/chat overrides.
- One owner per config key; seeds materialize with provenance.
- `storage` is the only SQL importer; no domain package cycles.
- Transport boundary owns request/response regex; chat does not re-implement it.
- Draft/group commit is one transaction; pending slots skip commit.
- Specialized party/universe/image calls never write cache ids.
- Chat lorebook books are entity-owned; export requires a copy.
- Identity prefixes and bundle manifest integrity.
- Guided scope/template chain and connection-owned output caps.
- Image jobs are decoupled from text streaming; startup marks interrupted jobs.

## Migration ledger

Temporary file: `docs/legacy/verification.md`. One row per archived claim.

| ID | Source | Claim (one line) | Class | Target | Verify | State |
|---|---|---|---|---|---|---|
| LV-<area>-<n> | archive path + section | ... | contract/decision/quirk/trap/obsolete | page + section | file:symbol or test | open/verified/stale/dropped |

- Cap: 8-12 rows per subsystem; more means the page is over-scoped.
- Close rule: every row `verified` or `dropped`; `stale` becomes a one-line
  Deferred lead with the exact symbol to inspect.
- The ledger is never a source of truth; a claim is written into a present page
  only after the code pass.
- Delete the file at P6. No permanent `docs/legacy/` tier.

## Phases

### P0 - Freeze and mechanics

Status: closed 2026-11-27. Delivered: baseline tag `docs-rebuild-baseline`,
`.rgignore` for the past scopes, `scripts/rotate-changelogs.ps1` (repo-relative)
replacing `docs/scripts/`, `docs/changelog/` with the planning entry, and a prose
freeze on the flat and extraction files. Gate met: `docsgen -check` green.

### P1 - Archive and extract

Status: closed 2026-11-27. Delivered: 13 flat narratives -> `narratives/`, 8 extractions -> `extractions/`,
32 plan records -> `plans/` (status header normalized to `Landed <date>`; every
record carries an archive banner that declares its remaining lists closed, so no
body was rewritten), 8 redirect stubs and `docs/subsystems/README.md` deleted,
`docs/archive/MANIFEST.md`, `docs/legacy/verification.md` (150 rows: 146 open,
4 dropped), readme and ARCHITECTURE links repointed, `docs/ui-components.md`
links retargeted to the archive.

- Approval-gated: root `AGENTS.md` pointer edit applied with owner approval -
  `readme.md` link casing fixed; `docs/deploy.md` link removed (procedure owner
  is `scripts/build.ps1`).
- Gate: `docs/` root contains only `ARCHITECTURE.md` plus the two code-coupled
  files (`ui-components.md`, `temporary-code.md`) that move at P2/P4; no present
  link to archive; no stub pages; `docsgen -check` green.
- Carried to P5: `stabilize-new-core.md` stays in `docs/plans/` for the O5
  decision; `image-history-editing.md` and `tts.md` stay open.

### P2 - Present foundation

Status: closed 2026-11-30. Delivered: `ARCHITECTURE.md` -> `docs/ARCHITECTURE.md`
(80 lines with the subsystem table), `data.md`, `configuration.md` +
`configuration-owners.md`, `providers.md`, `http.md`, `security.md` (all
`current`, <=80 lines, ASCII, skeleton complete), the `docsgen` temporary-code
policy link retargeted to `docs/ARCHITECTURE.md`, `docs/temporary-code.md`
archived, and the P2 ledger rows closed.
The declared `data-migrations.md` and `providers-connections.md` splits were not needed; both pages fit under the cap.

- Gate met: six pages `current`, <=80 lines, ASCII, skeleton complete.

### P3 - Present runtime

Status: closed 2026-11-30. Delivered: `chat.md` + `chat-reply.md` + `chat-drafts.md`,
`prompting.md` + `prompting-scroll.md` + `prompting-lore.md`, `generation.md`,
`libraries.md` + `libraries-sharing.md`, and `guided.md` (all `current`, <=80
lines, ASCII, skeleton complete); the generation, libraries, guided, and
`LV-ver-3` ledger rows closed; the subsystem table in `docs/ARCHITECTURE.md`
linked every page and split, with the chat row converted to links.
The declared `generation-images.md` split was not needed; the page fits under the cap.

- Gate met: ledger rows for these areas closed; no `unverified` page left.

### P4 - Surface and local scopes

Status: closed 2026-11-30. Delivered: `ui.md` + `ui-styling.md`, generated
`docs/generated/ui-components.md` with `docsgen` and tests retargeted,
`docs/ui-components.md` archived, seven directory `AGENTS.md` tripwires
(`storage`, `chat`, `scroll`, `httpapi`, `api`, `defaults`,
`webui/app/src/components/ui`), the product-overview `readme.md`, and the UI/ops
ledger rows closed. `docs/theming.md` was already archived at P1.

- Gate met: catalog check green; every tripwire <=20 lines.

### P5 - Future surface

Status: closed 2026-11-30. Delivered: `PLAN.md` reduced to `## Active` +
`## Deferred` with one-line linked items; open detail moved to topic files; the
duplicate detail table removed; `stabilize-new-core.md` archived after the O5
decision; the dated issue/spec note archived and its open work carried into
`guided-generation.md`, `chat-generation.md`, and `chat-sync-refactor.md`.

- Gate met: no completed checkboxes, no dates, and no status logs in the future
  work surface; every item links to open detail. The migration plan itself keeps
  its phase history and is archived at P6.

### P6 - Enforcement and close-out

Status: closed 2026-12-01. Delivered: `docsgen -check` now enforces R1-R11 from
`server/cmd/docsgen/docscheck.go` with focused tests (R12 stays in `checkDocs`);
`companion` -> `prompting-scroll.md`, `fsutil` -> `data.md`, `jsonc` ->
`configuration.md`, `refs` -> `libraries.md`, and `texttemplate` -> `guided.md`;
`LV-arch-5` verified in `chat.md` and `ui.md`; the ledger and `docs/legacy/`
deleted; this plan archived; archive README keeps policy plus the index while
`MANIFEST.md` keeps the retired-path map.

- R4 scope: curated present (`ARCHITECTURE.md`, `subsystems/`), future (`plans/`),
  and changelog files. Generated pages are machine facts owned by R12, archive is
  frozen history, and root `AGENTS.md` is the approval-gated control-plane entry
  point; R3 still caps every tripwire.
- R11 convention: a `No additional package` Owners line cross-references the real
  owner and is not counted as an owner declaration.
- Gate met: R1-R12 green with no allowlist; `docs/` root holds only
  `ARCHITECTURE.md`; no `docs/legacy`; the tree matches the target.
- Full `scripts/check.ps1` stops at the pre-existing
  `httpapi.TestGuidedCardGeneration` phrase assertion, caused by the uncommitted
  guided-defaults rewrite; P6 did not touch that path.

## Verification protocol (per page)

1. Read the owning code and `docs/generated/*` first; the archived prose is a
   claim list, not evidence.
2. For each claim: name the symbol/test, record `verified` or `stale` in the
   ledger.
3. Write the fixed skeleton; no section outside it.
4. If >80 lines after pruning, split by concept; never compress into paragraphs.
5. ASCII only; retype from source, never copy mojibake.
6. Present tense; no dates, status logs, or "remaining" lists.
7. Link only present pages and `docs/generated/`.

## Enforcement checks

| ID | Rule |
|---|---|
| R1 | `docs/ARCHITECTURE.md` <=80 lines |
| R2 | every `docs/subsystems/*.md` <=80 lines; required headings in order; `Status` in `current|unverified` |
| R3 | every `<base_src>/**/AGENTS.md` <=20 lines |
| R4 | present, future, and changelog files are 7-bit ASCII; archive is exempt (frozen history) |
| R5 | every `docs/subsystems/*.md` appears in the `docs/ARCHITECTURE.md` table, and vice versa |
| R6 | every relative link in present/future resolves |
| R7 | present docs contain no links into `docs/archive/` or `docs/changelog/` |
| R8 | `PLAN.md` has only `## Active` and `## Deferred`; no checked boxes, dates, or status logs |
| R9 | `docs/plans/*.md` contains no completed checkboxes |
| R10 | `docs/` root contains no files except `ARCHITECTURE.md` |
| R11 | every `server/src/*` package is named in exactly one subsystem `Owners` line |
| R12 | `docs/generated/*` is byte-identical to generator output |

Implementation: extend `server/cmd/docsgen` (`-check` path) and its tests; no
second docs tool. `scripts/check.ps1` already invokes `docsgen -check`.

## Risks

| Risk | Mitigation |
|---|---|
| Link rot during moves | P1 rewrites all inbound links; R6 blocks regressions |
| Information loss | Ledger row per claim; archive snapshot; close-out requires all rows closed |
| Code-coupled doc paths | P2/P4 update `docsgen` + tests before the move |
| In-flight uncommitted docs | P0 commits or parks the working tree first |
| Double-writing during migration | A page is written only in its phase; no placeholders |
| 80-line cap forces over-splitting | Split by concept, not by heading; cap ledger rows per page |
| Control-plane edits | Root `AGENTS.md` changes are approval-gated and pointer-only |
| Archive becomes a fourth tier | No-read policy + `.rgignore` + manifest; present never links it |
| Mojibake copy-paste | ASCII check R4; retype from code |

## Open decisions

| ID | Decision | Recommendation |
|---|---|---|
| O1 | Subsystem index owner | `docs/ARCHITECTURE.md` table; delete `docs/subsystems/README.md` |
| O2 | Component catalog | generated `docs/generated/ui-components.md`; fallback curated `docs/subsystems/ui-components.md` |
| O3 | Archive snapshot name | `docs/archive/legacy-2026-11/` with `MANIFEST.md` |
| O4 | Existing `docs/archive/logs/` | keep as past; `docs/changelog/` owns new entries |
| O5 | `stabilize-new-core.md` | archive unless a current owner revives it |

## Acceptance criteria

- Target tree only; no flat docs, no `docs/legacy/`, no stubs.
- `ARCHITECTURE.md` and every subsystem page <=80 lines with the fixed skeleton;
  every page `current` or explicitly `unverified` with symbols.
- Every `server/src/*` package owned by exactly one page.
- Directory tripwires exist for the high-risk dirs and are <=20 lines.
- Present/future/changelog are ASCII; all links resolve; no present link into
  past.
- `PLAN.md` is Active + Deferred only; `docs/plans/` holds open work only.
- R1-R12 enforced by `docsgen -check`; `scripts/check.ps1` green.
- `docs/legacy/verification.md` deleted; archive manifest complete.
- `readme.md` and `AGENTS.md` point only at the new surface.

## Out of scope

- Rewriting `docs/archive/` content or repairing its mojibake.
- Rewriting code comments beyond the paths named here.
- Changing generated doc content except the two hardcoded link paths.
- Adding a docs site or a second docs tool.
