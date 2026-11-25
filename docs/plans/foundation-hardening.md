# Foundation Hardening Plan (2026-11-19)

> **Status:** landed (2026-11-21). The primary sequence is closed; the rows
> marked partial/first-slice (D-026, D-028, D-073 remainder, D-083, and the
> deferred features) are tracked in [PLAN.md](PLAN.md) (Unverified / old). The successor
> [foundation-replan.md](foundation-replan.md) also closed 2026-11-22. This file
> is kept as the execution record and stops being edited.
>
> **Premise:** the program is not deployed. Breaking changes, dev-schema
> rebuilds, and destructive simplification are allowed. Prefer one mechanism
> with several consumers over two mechanisms kept in sync. The next phase is
> foundation hardening, not feature growth.

## Why this plan exists

The stack is feature-complete enough to run end to end and the important
boundaries are sound: `storage` is the only `database/sql` importer, `scroll`
is read-only with a golden-tested contributor order, jobs/pools/SSE replay
work, prompts flow through one `prompt.Messages` transform, and errors carry
machine codes.

What is left is **shape and truth**:

- Several docs still list landed work as pending, and two docs still describe
  code that no longer exists. That is how work gets duplicated.
- A few mechanisms are still implemented twice (galleries, route bodies,
  reaction prompt tails, combobox behavior).
- Several owners are still oversized (lorebooks, lorebook managers, character,
  universe, auth, `chatlog`, `defaults`, `api/types.ts`, `app-shell`,
  `settings-connections`, `party-manager`).
- Two small correctness risks remain: gallery read-modify-write is not one
  critical section, and the debug payload preview is a parallel prompt path
  instead of the real one.
- There is verified dead code and stale temporary notes.

Everything below is behavior-preserving unless a packet explicitly says
otherwise. Foundation first; user-visible gaps second; deferred features last.

## Baseline (measured 2026-11-19)

| Metric | Value |
|---|---|
| Go packages under `server/src` | 38 |
| Go source / tests | 177 files / 36,743 lines; 151 files / 22,899 lines |
| WebUI source / tests | 146 files / 35,324 lines; 80 files / 6,889 lines |
| HTTP route registrations | 161 |
| Typed `route[T]` call sites | 18 |
| Hand-written `writeJSON(..., errorBody{...})` sites | 124 |
| Largest Go files | `storage/chatlog.go` 907, `lorebooks/lorebooks.go` 852, `character/character.go` 737, `lorebookmgr/manager.go` 720, `universe/manager.go` 679, `defaults/defaults.go` 636, `auth/auth.go` 612, `chat/party.go` 550 |
| Largest TS files | `api/types.ts` 1046, `settings-connections.ts` 875, `party-manager.ts` 846, `app-shell.ts` 839, `chat-lorebook.ts` 701, `universe-editor.ts` 673, `chat-explorer.ts` 660, `context-inspector.ts` 620 |
| `go test ./...` | green |
| `npm test -- --run` | green, 406 tests |
| `golangci-lint run` | 0 issues |
| `tsc --noEmit --noUnusedLocals --noUnusedParameters` | 10 unused locals/imports (see FH-02) |

**Healthy — do not churn:** dependency direction, `scroll` contributors,
`prompt.Messages`, the job scheduler, SSE replay, error codes, gallery file
containment, backup staging, and the shared override/connection/reactor state.

---

## Reconciliation: what the docs still get wrong

This is the first packet's work list (audit record). Verified in the tree on
2026-11-19; every row below landed in FH-00/FH-02/FH-20, and the docs were
re-checked in the 2026-11-20 cleanup pass.

| Doc claim | Reality | Action |
|---|---|---|
| FEAT-04 "out-of-turn party generation" is pending | **Party-wide** generation landed (`chat/party_generate.go`, `POST /chats/{id}/party/generate`, `/party`, panel ⚡). **Per-member** Generate remains a TODO. | Split FEAT-04 into "party-wide (landed)" and "per-member (pending)". |
| D-075 command helper popup is pending | `state/commands.ts` + `command-help.ts` landed for commands and macros; quick-reply shortcuts are still only in the composer autocomplete. | Mark D-075 partially landed; add the quick-reply section when the popup is touched. |
| `temporary-code.md` says out-of-turn generation is missing | Party-wide path exists; per-member path does not. | Correct the bullet. |
| `testing.md` says fresh DBs run to schema v1 | System is v1, profile v8, chat v5. | Correct the doc (FH-00). |
| `debugging-improvements.md` is "proposed" and lists Phase-1 items as future | Thinking tab, payload capture, terminal filters, per-job replay, and prompt stats landed; cache summary/party diff/replay/diagnostic bundle did not. | Mark phases: 1 landed, 2 partial, 3–5 pending. |
| `scroll/seams.go` says compression is a no-op stub | Server/browser compression landed; the seam interfaces are **never called**. | Delete the dead seams (FH-02). |
| `chat/universe_prompt.go` TODO says character sheets will eventually be injected | Character sheets are now specialized lorebooks (D-040/G5). | Delete/replace the stale TODO. |
| `party-manager.ts` out-of-turn TODO says no generation exists | Party-wide generation exists; per-member does not. | Reword when FEAT-04 remainder is picked up. |
| `roadmap.md` baseline (149 routes, 34.4k Go lines) | 161 routes, 36.7k Go lines. | Refresh the baseline at the wave boundary. |

---

## Inventory: every pending item, ordered by foundation impact

The ordering rule: **truth → integrity → generalization → compartmentalization
→ deletion → shipped-gap UX → deferred features/tooling.** Items already
resolved are not listed; `PLAN.md` remains the durable ID record.

### Tier 0 — Truth and guardrails

| # | Item | ID | Evidence | Effort |
|---|---|---|---|---|
| 0.1 | Reconcile docs, statuses, and temporary notes — **landed 2026-11-19** | FH-00 | Table above | S |
| 0.2 | Audit golden tests before refactors; add missing gallery/prompt/budget cases — **landed 2026-11-20** | FH-01 | Existing suite already covered gallery sequential ops, budget trim, imports, and the four prompt kinds; added scene preview↔wire parity plus skipped concurrent-gallery guardrails for FH-03 | S–M |
| 0.3 | Delete verified dead code and stale comments — **landed 2026-11-19** | FH-02 | 10 TS unused locals/imports; dead `scroll` seams; stale TODOs | S |
| 0.4 | Keep version/schema facts in lockstep (QUAL-13) - **landed 2026-11-20** | QUAL-13 | `testing.md`/`versioning.md`/`database.md` agree on system v1, profile v8, chat v6, bundle v3 | S |

### Tier 1 — Integrity and one-implementation mechanisms

| # | Item | ID | Evidence | Effort |
|---|---|---|---|---|
| 1.1 | One gallery mutation core + atomic per-entity update — **landed 2026-11-20** | GEN-02 / FH-03 | `imageasset.Add/Update/Delete/Promote`; one write mutex per manager; concurrent-add tests enabled | M |
| 1.2 | One prepared-prompt path: blocks → budget → messages — **landed 2026-11-20** | FH-04 (new) | `renderMessages` in `chat/prompt_render.go` is the only Budget+Messages pair; scene, party, universe, image-textgen, and preview call it | S–M |
| 1.3 | Bundle manifest v3 integrity (`files: path,size,sha256`) — **landed 2026-11-20** | FH-05 / identity-and-sharing Part B | `bundle.Version = 3`; `Write` records every entry, `Read` validates v3 and accepts v2 | M |
| 1.4 | One copy-tree helper with containment and limits — **landed 2026-11-20** | FH-06 (new) | `fsutil.CopyTree/CopyFile` used by universe copy/import, backup staging, and storage snapshots; one implementation, bounded | S–M |
| 1.5 | Finish typed route adoption + one error shape — **landed 2026-11-20** | GEN-05 / FH-07 | Character, universe PUT, API/connection CRUD, backup, and shared handlers converted; `writeError` owns universe/backup mappings; 18 `route[T]` sites | M |
| 1.6 | Exercise the 1.0 release gate (migration on real copy, cross-version bundle, backup restore) — **landed 2026-11-20** | QUAL-01 / FH-08 | Migration, bundle v2→v3, backup/restore, HTTP bundle, and dbtool check/backup all passed; recorded in the archive checkpoint log | S–M |

### Tier 2 — Generalization

| # | Item | ID | Evidence | Effort |
|---|---|---|---|---|
| 2.1 | One reaction-prompt builder — **landed 2026-11-20** | GEN-08 / FH-09 | `reactionPlan` + five layouts; universe user/party/short and party piggyback/short share the tail appenders; golden files unchanged | M–L |
| 2.2 | Shared combobox query/navigation core — **landed 2026-11-20** | GEN-06 / FH-10 | `combobox.ts` used by `ui-select`/`ui-multiselect`; pick-panel chips have arrow/Home/End navigation | M |
| 2.3 | Cache-hint wrappers | GEN-07 | `contextWindowFor`/`contextWindowPartyFor` and `applyCacheHints`/`applyPartyCacheHints` differ only by payload kind; **skip until a third identity mode appears** | S |
| 2.4 | `defaults` split by responsibility — **landed 2026-11-20** | FH-12 (new) | doc/types/fallback/load/merge; no duplicated prompt constants | S |
| 2.5 | One gallery HTTP adapter (optional after 1.1) — **landed 2026-11-20** | FH-03 (extend) | `entity_image_routes.go` now shares upload/patch/delete/primary/serve helpers; per-entity handlers only resolve the target | S–M |

### Tier 3 — Compartmentalization

| # | Item | ID | Evidence | Effort |
|---|---|---|---|---|
| 3.1 | `lorebooks` → spec/evaluate/render — **landed 2026-11-20** | CMP-02 / FH-11 | Split into doc/spec/evaluate/render; public API unchanged | M |
| 3.2 | `lorebookmgr` → target/books/entries/resolve — **landed 2026-11-20** | CMP-03 / FH-11 | Split into target/books/entries/resolve + manager; public API unchanged | M |
| 3.3 | `character` / `universe` split — **landed 2026-11-20** | CMP-04 / FH-12 | Character doc/sheet/manager/import; universe doc/manager/import/lorebook; public APIs unchanged | M |
| 3.4 | `chat/party.go` split — **landed 2026-11-20** | CMP-05 / FH-13 | `party_triggers.go` / `party_settings.go` / `party_roster.go`; settings layer + roster under one file each | M |
| 3.5 | `storage/chatlog.go` split (optional; high cohesion) | CMP-06 / FH-13 | 907 lines; deferred — split only when the next chatlog change lands | M |
| 3.6 | `auth` → accounts/sessions/invitations (only if touched) | CMP-07 / FH-13 | 612 lines; deferred — split when auth is next touched | M |
| 3.7 | `api/types.ts` split by domain behind a barrel — **landed 2026-11-20** | CMP-10 / FH-14 | 11 `types-*.ts` domain files + type-only barrel; imports unchanged | S–M |
| 3.8 | UI orchestration split: `app-shell`, `settings-connections`, `party-manager` — **landed 2026-11-20** | CMP-08 / FH-14 | auth gate + window table + windowing helpers; model catalog; party trigger modal + draft selector | M |
| 3.9 | UI screen split: `chat-lorebook`, `chat-explorer`, `context-inspector` — **landed 2026-11-20** | CMP-09 / FH-15 | Host-view modules: `lorebook-views` / `chat-explorer-views` / `context-views`; elements keep state + actions | M |
| 3.10 | `chat-settings` split by tab — **landed 2026-11-20** | D-002 / FH-15 | General tab in `chat-settings-views`; Images/History were already separate panels and state notes became their own overlay | M |
| 3.11 | `chat/image*.go` split by stage — **landed 2026-11-20** | FH-13 (new) | `image.go` (rows) / `image_job.go` (run+status+recovery) / `image_auto.go` (trigger); settings/prompt/pipeline unchanged | S–M |
| 3.12 | Physical component directories (`chat/`, `settings/`, `library/`, `ui/`) | D-012 | Deferred; do after 3.7–3.10 | M |

### Tier 4 — Deletion and documentation hygiene

| # | Item | ID | Evidence | Effort |
|---|---|---|---|---|
| 4.1 | Archive/completion-mark retired plans — **landed 2026-11-19** | FH-00 | `foundation-consolidation.md`, `priority-audit.md`, `scroll-context-profiles.md` carry historical/superseded status; `README.md` indexes them as historical | S |
| 4.2 | Empty `templates/config/` and `templates/defines/` — **landed 2026-11-19** | FH-00 | Both were empty and untracked; removed | S |
| 4.3 | Remove dead scroll seams and stale comments — **landed 2026-11-19** | FH-02 | `scroll/seams.go` deleted, `engine.go` fields removed, stale TODOs replaced | S |
| 4.4 | Absorb/retire archived architectural spec — **landed 2026-11-20** | D-007 / FH-16 | Audited against `readme.md`/`systems.md`; live content covered, stale export deleted; `readme`/`AGENTS`/docs-index references removed | S |
| 4.5 | Fix stale `scratchpad` open questions — **landed 2026-11-19** | FH-00 | D-013 was resolved and is no longer listed | S |

### Tier 5 — Incomplete shipped behavior and observability

| # | Item | ID | Evidence | Effort |
|---|---|---|---|---|
| 5.1 | Cache observability: cache summary, party diff, divergence fingerprint, estimate-vs-provider badge — **landed 2026-11-20** | debugging Phase 3 / FH-17 | `state/cache-summary.ts` + Prompt-tab badges; party prompt shared-prefix/first-divergence in the payload viewer | M |
| 5.2 | Replay + diagnostic bundle + correlation IDs — **bundle/correlation landed 2026-11-20; replay deferred (D-083)** | debugging Phases 4–5 / FH-17 | Diagnostic bundle (`state/diagnostics.ts`), turn↔job `job_id`, payload copy/download; replay needs a raw-body transport path | M |
| 5.3 | Party display modes (`panel \| last-reply \| both`, swipes, status, compact context) — **landed 2026-11-20** | FEAT-03 / FH-18 | `party.display` setting; panel hides swipes in last-reply mode, tail hides transient party text in panel mode, panel lists recent committed party turns (click to expand) | M |
| 5.4 | Per-member out-of-turn Generate — **landed 2026-11-20** | FEAT-04 remainder / FH-18 | `member` on `POST /chats/{id}/party/generate`; forced-member party phase; per-row ⚡ in the panel | M |
| 5.5 | Image management: regenerate with overrides, variants, retry, metadata inspector — **landed 2026-11-20** | D-077 / FH-19 | `POST /chats/{id}/images/{imageID}/regenerate` + `variant_of`/`steps`/`cfg` (chat v6); `image-inspector` dialog; variant arrows per group | M |
| 5.6 | Collapsible image rows + expand/collapse-all — **landed 2026-11-20** | D-078 / FH-19 | Thumbnail rows with per-row expand; media-rail toggle persists `layout.images_collapsed` | S |
| 5.7 | Image lab menu entry — **landed then revised 2026-11-20** | D-071 / FH-19 | The Image lab lives in the Debug window's Images tab; the standalone landing/Global entries were removed in the FH-19 revision (entry now under Global → Debug) | S–M |
| 5.8 | Connections tab redesign — **partially landed 2026-11-20** | D-073 / FH-20 | API titles are names again (ids moved to the meta line); the full IA/row redesign remains | M |
| 5.9 | Model picker catalog/filter affordances + provider capability fallback — **landed 2026-11-20** | D-074, D-076, D-072 remainder / FH-20 | Picker shows count/path/type and offers show-all (`?all=1`); OpenAI id-only catalogs stay unfiltered by decision | S–M |
| 5.10 | Unified Generation workspace - **landed 2026-11-20** | D-069 / FH-20 | One Generation tab with shared sub-navigation: Connections, Global Queue, Images panes; `?tab=connections|queue|images` deep links | M |
| 5.11 | Toggle switch component — **landed 2026-11-20** | D-065 / FH-20 | `ui-toggle` (role=switch, keyboard, reduced motion) used by Debug and party settings | S–M |
| 5.12 | Profile tab reorganization - **landed 2026-11-20** | D-066 / FH-20 | Identity, New-chat cast/promptbook, prompt grouping, party + connection defaults, read-only scroll/cache summary, Account | M |
| 5.13 | Theme presets — **landed 2026-11-20** | D-067 / FH-20 | Appearance offers dark/light/high-contrast palettes (`UI_PRESETS`) alongside the per-token editor | M |
| 5.14 | Popover/anchored panel - **landed 2026-11-20** | D-068 / FH-20 | `ui-popover` (fixed-position, clamp/flip, Escape/outside close) used by the party panel's committed-turn reader and the UI kit | S–M |
| 5.15 | Menu accessibility follow-up + `pick-panel` keyboard filters - **landed 2026-11-20** | D-025 / FH-10, FH-20 | Pick-panel chip navigation, roving menubar tab stop, typeahead, Home/End, Tab dismiss, and chat-header More overflow | M |
| 5.16 | Command bus / shortcut registry | D-026 / FH-20 | Individual CustomEvents | M |
| 5.17 | `MenuController` extraction | D-028 / FH-20 | One menu surface only | S |
| 5.18 | About/version row — **landed 2026-11-20** | D-079 / FH-20 | Settings → About (build, auth mode, listen, session, profile) + diagnostic bundle download | S |
| 5.19 | Compression fallback ladder + remaining tuning - **landed 2026-11-20** | D-057, D-081 / FH-21 | Session-only load ladder (DistilRoBERTa q8 → DistilBERT q8 → TinyBERT fp32) with a status/settings notice; level→keep mapping owned by `compressor.KeepForLevel`; C bucket pinned against actual compressed size | M |
| 5.20 | Release tag `v0.1.0` after the hardening wave | QUAL-01 / FH-08 | No tags exist | S |
| 5.21 | List quick-reply shortcuts in the Commands & macros popup - **landed 2026-11-20** | D-075 remainder / FH-20 | The popup lists profile quick replies (shortcut + first line), reloading on change | S |

### Tier 6 — Deferred features and tooling

| # | Item | ID | Evidence | Effort |
|---|---|---|---|---|
| 6.1 | TTS pipeline | D-005 / FH-22 | Placeholder package + ready plan | M–L |
| 6.2 | Retrieval / volatile history + websearch | D-031 / FH-22 | `textmatch` and vector fields ready; no embeddings/fusion | L |
| 6.3 | Chat sharing bundles | D-038 / FH-22 | Lowest priority; branching exists | M |
| 6.4 | Generic instruction → parse → dispatch framework - **first slice landed 2026-11-20** | D-052 / FH-22 | `action` registry; `<preplan>`/`<state>` are built-in actions; instruction builders, toggles, and more actions remain | M |
| 6.5 | Guided card generation | D-053 / FH-22 | Needs 6.4 (registry now exists; no card-review flow yet) | M |
| 6.6 | Dice-roll prompt buttons - **landed 2026-11-20** | D-054 / FH-22 | `/roll [NdM±K] [prompt]` in the command registry; roll once at enqueue, line prepended | S |
| 6.7 | Character expressions | D-056 / FH-22 | Tagged gallery ready; parser missing | M |
| 6.8 | Coverage thresholds - **landed 2026-11-20** | D-011 / FH-23 | `server/cmd/covercheck` enforces total 65% + 12 package floors; wired into `check` and CI | M |
| 6.9 | E2E in CI + menu helper library - **landed 2026-11-20 (advisory job)** | D-010, D-027 / FH-23 | `menu.mjs` helpers; landing and rewritten reply smokes green locally; CI job manual/tag + `continue-on-error` runs both | M |
| 6.10 | Schema docs from Go types - **request bodies landed 2026-11-20** | D-015 / FH-23 | `docs/generated/api-requests.md` from `route(...)` handlers; response shapes stay prose | M |
| 6.11 | Deeper frontend route extraction in docsgen - **landed 2026-11-20** | D-009 / FH-23 | Child-window elements + Settings/chat-settings tabs generated | S |
| 6.12 | Local Windows `go test -race` - **partially landed 2026-11-20** | D-008 / FH-23 | `check.ps1 -Race` with CGO detection; no compiler on this box | S |

---

## Replanned sequence

### Wave F1 — Truth, guardrails, integrity (do first)

**FH-00 — Reconcile the plan (S) — landed 2026-11-19.**
Update the deferred list, now `PLAN.md` (D-075 partially landed; FEAT-04 split; D-076 partial),
`roadmap.md` (statuses + baseline), `temporary-code.md` (out-of-turn split),
`testing.md` (schema versions), `debugging-improvements.md` (phase statuses),
and `scratchpad.md` (drop D-013). Mark historical plans clearly. No code.

**FH-01 — Guardrail audit (S–M) — landed 2026-11-20.**
Existing coverage was already strong: `character/images_test.go` and
`universe/images_test.go` pin add → primary → update → delete; `chat/prompt`
pins budget trim order and newest-turn protection; `universe/import_test.go`
and `character/import_test.go` pin import modes and upgrades; `prompt_golden_test.go`
pins scene, party individual/grouped, universe reaction, and the preview.
Added the missing parity check (`TestPreviewSceneMatchesReply`: the debug
preview and the real scene request must produce identical messages) and two
concurrency guardrails (`TestImageGalleryConcurrentAdds`,
`TestUniverseImageConcurrentAdds`) that stay skipped until FH-03 serializes the
gallery read-modify-write.

**FH-02 — Delete verified crud (S) — landed 2026-11-19.**
- Remove unused TS locals/imports reported by
  `tsc --noEmit --noUnusedLocals --noUnusedParameters`:
  `connection-editor-views.ts:37`, `connection-guide.test.ts:2`,
  `party-manager.ts` imports (`sync`, `matchesSearch`, `UniverseSummary`),
  `party-settings-form.ts:96`, `settings-characters.ts:84`,
  `settings-connections.ts:19`, `ui-splitter.ts:79`, `ui-tabs.test.ts:2`.
- Delete `scroll/seams.go` (`Compressor`, `CompressorWaiter`, `Summarizer`,
  `Noop*`) and the two unused `Manager` fields. Compression is chat-side now;
  the summarizer is chat-side at save time. Keep the extension point only if a
  real caller is added in the same change.
- Replace the stale `chat/universe_prompt.go` character-injection TODO and the
  `chat/reply.go` tombstone comment with current facts.
- Add `--noUnusedLocals --noUnusedParameters` to the UI check (or a dedicated
  `npm run lint:unused`) so this cannot regress.

**FH-03 — Gallery core + atomicity (M) — landed 2026-11-20.**
- `imageasset` now owns the four slice mutations (`Add`, `Update`, `Delete`,
  `Promote`) plus their normalization/not-found errors; callers keep the asset
  shape and storage unchanged.
- `character.Manager` has one write mutex; `universe.Manager` has a write mutex
  around filesystem writes and the reload that follows (`Load`/`saveLocked`),
  so a gallery op cannot interleave with a card save, rename, delete, import,
  copy, or another gallery op.
- The character and universe gallery methods are one read-modify-write critical
  section; files are removed only after a successful row write.
- The HTTP gallery handlers share the upload/tags/delete/primary/serve shapes;
  per-entity handlers only resolve the entity and call the manager.
- `TestImageGalleryConcurrentAdds` and `TestUniverseImageConcurrentAdds` are
  enabled and pass; `imageasset` has direct helper tests.

**FH-04 — One prepared-prompt path (S–M) — landed 2026-11-20.**
`chat/prompt_render.go` now owns `renderMessages`, which performs
`prompt.Budget` then `prompt.Messages` and returns the trimmed blocks, the
provider messages, and the budget report. The scene, party single/grouped,
universe reaction, image-textgen, and debug preview all go through it; the
preview's `Blocks` field is the same trimmed slice the provider sees.
`TestPreviewSceneMatchesReply` pins preview↔wire equality, and the golden
tests for scene, party individual/grouped, and universe reaction are unchanged.

**FH-05 — Bundle integrity manifest v3 (M) — landed 2026-11-20.**
`bundle.Version` is 3 and `Manifest.Files` carries `{path,size,sha256}` for
every archive entry. `Write` computes the list from the exact bytes it writes;
`Read` accepts v2 archives without the list and, for v3, rejects missing,
extra, duplicate, wrong-size, or wrong-hash entries. Tests cover v2
compatibility, a valid v3 round trip, and tampered/missing/extra entries.
`docs/sharing.md`, `docs/versioning.md`, and the identity/sharing plan record
the format.

**FH-06 — Copy-tree helper (S–M) — landed 2026-11-20.**
New `server/src/fsutil` owns bounded `CopyTree`/`CopyFile` with path
containment, per-file/total/file-count limits, mode preservation, and symlink/
non-regular skipping. Universe import/copy uses `ImportLimits` (matches the
sharing-archive bounds); backup and storage snapshots use `DefaultLimits`.
The storage manifest-aware wrapper now only maps the helper's returned relative
paths into the manifest; the tar writer was left untouched.

**FH-07 — Route helper + error shape (M) — landed 2026-11-20.**
Converted the low-risk resource files to the shared shape:
`character_routes.go`, `universe_routes.go` (PUT), `api_routes.go` (API and
connection CRUD), `backup_routes.go`, and the non-upload shared handlers.
`writeError` now classifies `universe.ErrExists` (409 conflict) and
`backup.ErrNotFound` / `backup.ErrInvalidName` (404 / 400), so the backup-only
error mapper is gone. Handlers that must preserve a specific message
(character import, universe get/delete/copy) and the streaming/upload/provider
paths stay hand-written on purpose. Typed `route[T]` call sites: 11 → 18.

**FH-08 — Release gate dry run (S–M) — landed 2026-11-20.**
Migration (v7→v8 profile, v3→v4 chat), bundle v2→v3 compatibility and v3
integrity rejection, storage backup, manager restore, HTTP bundle import, and
the `dbtool` check/backup CLI were exercised on a seeded real data layout.
Results are recorded in `docs/archive/logs/`; no code or schema changed.

### Wave F2 — Generalization

**FH-09 — Reaction prompt builder (M–L) — landed 2026-11-20.**
`chat/reaction_prompt.go` owns `reactionPlan`/`reactionMessages` and the shared
main-reply, reaction, pacing, post, and final appenders. Five layouts cover
universe user/party/short and party piggyback/short; callers now fill a plan
instead of assembling blocks. The cached-prefix boundary is computed per layout
and unchanged. Scene, party individual/grouped, universe reaction, and preview
golden files are identical; the full chat test suite passes.

**FH-10 — Combobox core (M) — landed 2026-11-20.**
New `webui/app/src/components/ui/combobox.ts` owns query filtering (`matchesSearch`),
first/last/move active index (disabled-aware), open-key recognition, fixed-menu
positioning, and position equality. `ui-select` uses it for filtering,
navigation, Home/End, and menu measurement; `ui-multiselect` uses it for
suggestion filtering (now includes option meta), navigation, and Home/End.
`pick-panel` filter chips gained ArrowLeft/Right/Home/End focus movement and
`aria-pressed`. Tests: new combobox core, multiselect meta/Home/End, and
pick-panel chip navigation.

### Wave F3 — Compartmentalization (server, then UI)

**FH-11 — Server owners I (M) — landed 2026-11-20.**
`lorebooks` is split into `doc.go` (package contract), `spec.go` (types,
Normalize, Spec, Validate), `evaluate.go` (Triggered/trigger/window/Evaluate),
and `render.go` (baked/append/update/transient). `lorebookmgr` is split into
`target.go` (types/parsing/target validation/notify scope), `books.go`
(listing/detail/book CRUD), `entries.go` (entry CRUD/emit/record mapping), and
`resolve.go` (ResolveChat); `manager.go` keeps the manager/compressor.
Public APIs and behavior are unchanged; package tests pass without edits.

**FH-12 — Server owners II (M) — landed 2026-11-20.**
`character` is split into `doc.go`, `sheet.go` (types/defaults/validation/record
mapping), `character.go` (manager CRUD/lifecycle), and `import.go`
(ImportSheet/Import helpers); `templates.go`, `images.go`, and `render.go` stay.
`universe` is split into `doc.go`, `manager.go` (scan/save/delete/list),
`import.go` (copy/export/import), and `lorebook.go`; `types.go` and `images.go`
stay. `defaults` is split into `doc.go`, `types.go`, `fallback.go`, `load.go`,
and `merge.go`. Public APIs are unchanged; package tests pass without edits.

**FH-13 — Server owners III (M) — landed 2026-11-20.**
`chat/party.go` is split into `party_triggers.go` (trigger types/parse/validate),
`party_settings.go` (settings, patch/apply, `partySettingsLayer`, prompt merge
helpers), and `party_roster.go` (roster reads, add/delete/update, cast names);
`partyconfig.go`, `party_turns.go`, `party_universe.go`, `party_prompt.go`, and
`party_facade.go` stay. `chat/image.go` keeps the row/view API
(`ImageView`, `StartImage`, list/get/delete, asset path); `image_job.go` owns
execution (`runImageJob`, provider reporting, finish/fail/status/publish,
`RecoverInterruptedImages`); `image_auto.go` owns the post-reply trigger; the
existing `image_settings.go`, `image_prompt.go`, and `image_pipeline.go` are
unchanged. `storage/chatlog.go` and `auth` stay as-is by their conditional rule
(split only when the next change touches them). Public APIs, prompt output, and
behavior are unchanged; `chat` tests pass without edits.

**FH-14 — UI types and orchestration (S–M) — landed 2026-11-20.**
`api/types.ts` is now a type-only barrel (`export type *`) over eleven domain
files: `types-chat`, `types-party`, `types-character`, `types-universe`,
`types-lorebook`, `types-settings`, `types-api`, `types-context`, `types-image`,
`types-jobs`, and `types-admin`. Screens keep importing the barrel; declaration
inventory is unchanged. `app-shell` drops auth state into `state/auth-gate.ts`
(login/setup/invite/logout + one route hook) and its child-window element table
into `components/app-shell-windows.ts`; tab/guide/lorebook normalization and the
chat-label fallback move to `state/windowing.ts`. `settings-connections` keeps
its fields but backs `_models*` with `state/model-catalog.ts` (one cached
API/connection list). `party-manager` renders the per-member trigger editor
through `components/chat/party-trigger-modal.ts` (styles and form moved with it) and
selects live drafts with `partyDraftFor` from `state/party.ts`; dead modal/panel
CSS was removed. Element tags, events, and public properties are unchanged.

**FH-15 — UI screens (M) — landed 2026-11-20.**
Screens keep their state and actions; the markup moved into host-view modules
(the same pattern as `connection-*-views.ts`). `chat-lorebook` renders through
`lorebook-views.ts` (books pane + attachments, entries pane, entry editor, and
the pick item/filter builders). `chat-explorer` renders through
`chat-explorer-views.ts` (`renderLastChat`, `renderChatList`, `renderNewChat`,
plus the chat/universe item + filter builders and connection options).
`context-inspector` renders through `context-views.ts` (header, tabs, meter,
Settings tab, block/section views; `numberField` moved with them).
`chat-settings` renders its General tab through `chat-settings-views.ts`
(`renderGeneralTab` + connection options, scenario note, prompt list); Images,
History, and State were already separate panels. `last-reply` was left alone:
FH-17 has not grown it yet, which is its stated trigger.

### Wave F4 — Deletion, docs, observability

**FH-16 — Documentation and artifact cleanup (S) — landed 2026-11-20.**
The archived architectural spec was audited section by section against
`readme.md` and `docs/systems.md`; every live rule (topology, storage ownership,
window math, payload buckets, compression, lorebook triggers, party, jobs,
images) is covered there, while the export still described removed code
(`swipe.go`, `App_Core.db` ownership, old allocation). It was deleted, its
references removed from `readme.md`, `AGENTS.md`, and the docs index, and
D-007 closed. The docs index at the time stated the plan status vocabulary and
the retirement rule (git history keeps removed text). `docs/scratchpad.md` is
pruned to verification notes; open work lives only in `PLAN.md` and the active
plan. The empty `templates/config` / `templates/defines` folders were already
removed in FH-00, and `archive/wave-1.md` already carried its landed status. The
roadmap baseline snapshot was re-measured (see `plans/roadmap.md`).

**FH-17 — Debug observability (M) — first increment landed 2026-11-20; replay deferred.**
Cache observability: `state/cache-summary.ts` turns `PromptMeta` into read/created
totals, a hit ratio, and a reported/unreported flag; the Turn-details Prompt tab
renders hit-ratio and usage-vs-estimate badges. Party diff: `state/prompt-diff.ts`
compares the scene prompt with each party preview and the payload viewer lists
shared messages/chars plus the first divergence, alongside copy and download of
the whole preview. Correlation: `TurnMeta.JobID` is stamped at draft creation
and variant append (the draft commit copies it onto the turn), so every
detail window names the producing job; `JobView.turn_id`/`draft_key` already
point the other way, and the client types now expose both. Diagnostic bundle:
`state/diagnostics.ts` + Settings → Debug download the system/build identity,
current chat, context payload, active jobs, capture entries, and terminal tail.
Replay is deferred as D-083: it needs a raw-body passthrough in the provider
protocol layer so a stored request can be re-sent without rebuilding it, and
stored payloads are opt-in.

**FH-18 — Party completeness (M) — landed 2026-11-20.**
Per-member Generate: `POST /chats/{id}/party/generate` accepts an optional
`member`, `StartParty` validates the row, the job carries the member, and
`GenerateParty`/`runPartyPhases` take a forced member that bypasses triggers
and turn selection while reusing the normal slot reservation, streaming, and
commit path. The panel's member rows have a ⚡ action (disabled while that
member generates). Display mode: `party.display` (`panel | last-reply | both`,
default both) rides the layered party settings. In `last-reply` the panel hides
its swipe carousels; in `panel` the tail omits transient party drafts,
placeholders, and live job boxes, and the panel lists the six most recent
committed party turns with inline expand/collapse. Block-level regeneration of
consecutive party replies is deferred as D-084 (per-member regeneration already
works).

**FH-19 — Image surface (M) — landed 2026-11-20.**
Per-image regenerate: `POST /chats/{id}/images/{imageID}/regenerate` copies the
source row (prompt/negative/focus/anchor) with optional size/steps/CFG/seed
overrides, writes a new row whose `variant_of` points at the group root, and
queues the normal image job (retry is the same call with no overrides). Chat
schema v6 adds `variant_of`, `steps`, `cfg`; `runImageJob` applies the row's
overrides and seed before the provider call. UI: `image-inspector` shows the
metadata and the override form; history groups variants into one row with ‹ ›
arrows. Collapsible rows: `chat-image-row` renders a thumbnail strip when
`layout.images_collapsed` is set, with a per-row expand; the media-rail header
owns the global expand/collapse-all toggle (persisted in `user.config.layout`).
Image lab lives only as the Debug window's Images tab (D-071 revision): the
landing/Global entries were removed once that tab existed.

**FH-20 — Settings/connections UX (M) — landed 2026-11-20 (except D-073/D-026/D-028).**
Landed: the shared **`ui-toggle`** switch (role=switch, keyboard, reduced motion)
now renders Debug's capture toggles and the party enabled/state-note switches;
**theme presets** (dark/light/high contrast) in Appearance via `UI_PRESETS`;
**model picker affordances** — the picker reports count/type/catalog path and
unfiltered state, and a show-all/filter-by-type toggle drives the new `?all=1`
models parameter (API and connection catalogs); the **Commands & macros** popup
lists profile quick replies and refreshes on change; API rows lead with the name
and keep the row id in the meta line (partial D-073); and **Settings → About**
reports build/auth/listen/session/profile and downloads the diagnostic bundle.
The unified Generation workspace (D-069), Profile reorg (D-066), menubar
semantics (D-025), and the popover extraction (D-068) landed later the same
day. Still open: the full Connections information-architecture/row redesign
(D-073), the app-wide command bus (D-026), and the `MenuController` extraction
(D-028, trigger-based).

**FH-21 — Compression (M) — landed 2026-11-20.**
The browser worker now walks a **model load ladder** (D-057): the configured
checkpoint loads first, and a failed load retries DistilRoBERTa q8 → DistilBERT
q8 → TinyBERT fp32 (`COMPRESSOR_FALLBACK_LADDER`,
`compressorLoadingLadder`). The fallback is session-only — the saved
`compressor.model` is never rewritten, so saving or **retry model load** starts
from the user's explicit choice again; the active fallback is reported through
`onFallback` → `store.compressorFallback`, the status bar's `compress:` line,
and a Settings → Compression notice. The level→keep mapping now has one owner
(`compressor.KeepForLevel`) consumed by the browser mirror, the server worker,
and `scroll.CompressionKeep`, and the rule that the Scroll budget level owns the
effective keep rate/switch moved out of `space.go` wiring into
`compressor.ConfigFromProfile` (`ApplyScrollLevel`) where it is unit-tested.
The C-target/keep-rate relationship is pinned by
`TestAllocateCompressionTargetUsesCompressedSize`: the bucket measures each
group's actual compressed rendering and refuses to overflow, falling back to the
summary head. Chunk/overlap and the LLMLingua force-token/drop-consecutive
defaults were reviewed and kept as shipped.

**FH-22 — Deferred features (M-L) — first slice landed 2026-11-20.**
Landed: the **reply-block action framework** (D-052, `server/src/action/`).
`action.Action{Tag, MainOnly, Parse, Apply}` + `action.Run` strips registered
blocks in slice order, collects bodies per tag, and dispatches in-scope
handlers, returning `{Visible, Blocks, Errors}`; unknown tags stay visible and
a parse/handler failure is collected instead of discarding the reply.
`chat/actions.go` holds the ordered built-ins — `<preplan>` (strip-only, bodies
join into the history summary) and `<state>` (`MainOnly`, `## Name` sections →
`chatsettings.ParseStateSections` → `applyStateWrites`) — and the syntax now
lives once in `action.Pattern`, with `summarizer.Extract*`/`ParseStateBlock`
kept as thin wrappers so party paths are unchanged. Also landed: **dice**
(D-054) — `/roll [NdM±K] [prompt]` in the prompt-command registry (bare `/roll`
is a d20, 1-20 dice, d2-d100, ±99), resolved once when the prompt is enqueued
and sent as `2d6+3 = 12 (4 + 5 + 3)` before the prompt, with an injectable RNG
for tests. Still open: TTS (D-005), retrieval/websearch (D-031), chat bundles
(D-038), guided card generation (D-053), expressions (D-056), plus per-action
instruction builders/toggles in the framework.

**FH-23 — Tooling (M) — landed 2026-11-20.**
**Coverage floors** (D-011): `server/cmd/covercheck` parses the `go test
-coverprofile` output and fails on a 65% total or a curated package floor
(`action` 95, `chat` 72, `chat/prompt` 90, `chatsettings` 60, `character` 75,
`compressor` 65, `httpapi` 58, `lorebooks` 84, `scroll` 80, `storage` 45,
`universe` 68, `user` 32), wired into `scripts/check` (`-SkipCoverage` /
`--skip-coverage`) and CI. **Docs** (D-015, D-009): docsgen now emits
`docs/generated/api-requests.md` (each write route's decoded request type and
its exported fields, including inline structs) and extends `routes.md` with the
child-window element table and the Settings/chat-settings tab catalogs.
**E2E** (D-027, D-010): `scripts/e2e/menu.mjs` owns the shadow-root traversal
behind `data-menu-id`/`data-panel-path`; `ui-smoke.mjs` uses it and now passes
locally against the current universe editor (`ui-tabs`, `pick-panel`,
identity-prefixed universe names). The run scripts resolve the packaged binary
under `builds/<target>/` and pass `-character-root`; the rewritten reply smoke
is opt-in (`--reply`) and runs in the advisory CI job. CI gains an advisory, manual/tag-only
`e2e` job that builds the Linux package and runs the landing smoke.
**Local race** (D-008): `check.ps1 -Race` runs the suite when `CGO_ENABLED=1`
and prints a skip note otherwise (this box has no C compiler; CI owns the race
run).

### Wave F5 — Shipped-gap UX and features

Order by user value, not architecture:

1. **FH-18 — Party completeness**: display modes + per-member Generate
   (FEAT-03, FEAT-04 remainder).
2. **FH-19 — Image surface**: regenerate with overrides/variants, metadata
   inspector, collapsible rows, menu entry (D-077, D-078, D-071).
3. **FH-20 — Connections/settings** (landed 2026-11-20): Generation workspace,
   Profile reorg, menu accessibility, and the popover landed; remaining are the
   Connections IA redesign, the command bus, and the MenuController extraction
   (D-073 remainder, D-026, D-028).
4. **FH-21 — Compression** (landed 2026-11-20): fallback model ladder,
   level→keep ownership, C-target pinning (D-057, D-081).
5. **FH-22 — Deferred features** (first slice landed 2026-11-20): action
   framework + dice remain landed; TTS, retrieval/websearch, chat bundles,
   guided card generation, expressions open (D-005, D-031, D-038, D-052
   remainder, D-053, D-054 landed, D-056).
6. **FH-23 - Tooling** (landed 2026-11-20): coverage floors, request-body docs,
   frontend route extraction, menu helpers + advisory E2E job, `-Race` switch
   (D-011, D-015, D-009, D-027, D-010, D-008 partial).


---

## Packet rules and gates

1. **Truth before motion.** FH-00 lands first; do not start a refactor while
   the doc still says the old behavior is pending.
2. **Golden test first.** Prompt arrays (scene, party single/grouped, universe
   reaction), gallery mutations, budget trimming, import modes, and wire bodies
   are load-bearing. Pin them before moving code.
3. **One mechanism, one implementation.** Two consumers are required before a
   shared module. If a helper has one caller, leave it alone or delete it.
4. **No boundary churn.** `chat.Scroll`, `api.Client`, `storage.Manager`, the
   contributor list, and route shapes stay stable unless a packet says so.
5. **One file per packet commit.** Never move a file and change behavior in the
   same commit; never mix a route conversion with a feature.
6. **Green after every packet:**
   - `gofmt -w`, `go vet ./...`, `go test ./...`, `golangci-lint run` (server)
   - `npm test -- --run`, `npm run build`, and the new unused-symbol check
     (webui)
   - `scripts/docs` after route/schema/package changes
   - `scripts/check` at each wave boundary
7. **Schema:** prefer a dev-schema rebuild while undeployed, but any released
   shape follows `versioning.md` (append a migration, bump the version, update
   generated docs).
8. **Wave close:** one `docs/archive/logs/YYYY-MM-DD.md` entry, update
   `PLAN.md` for slips, and prune `scratchpad.md`.

## Dependency notes

- FH-04 (render helper) must precede FH-09 (reaction builder).
- FH-03 (gallery core) should precede FH-15 if the gallery UI is touched.
- FH-14 (`api/types.ts`) should precede the larger UI splits.
- FH-17 (debug observability) can run in parallel after FH-04.
- FH-18/FH-19 are UI-only and can run in parallel with late server splits if
  the files do not overlap.
- Do **not** start D-012 (physical directory reorg) until FH-14/FH-15 settle
  ownership; otherwise the move churns twice.

## Risk register

| Risk | Mitigation |
|---|---|
| Over-abstraction from a one-caller helper | Two-consumer rule; delete dead helpers in the same change. |
| Prompt-cache regression from reordering blocks | Contributors untouched; block-order golden test stays; builders only add/remove tail blocks at documented seams. |
| Preview and wire drift while “sharing” a helper | The helper returns messages only; the preview must call the same function, not a copy. Add a parity test. |
| Gallery refactor changing file lifecycle | Test failed-save rollback and concurrent adds; remove files only after a successful row write. |
| Route conversion changing status codes | One resource file per packet; no behavior edits; existing HTTP tests pin status/body. |
| File split hiding a behavior change | Moves only; no logic edits in split commits; tests unchanged. |
| UI split breaking element tags/events | Keep tags, properties, and event names stable; component tests stay green. |
| Docs drifting again | FH-00 + wave-close checklist; generated docs check in CI. |

## Definition of done for this plan

- Every landed item is marked landed in `PLAN.md` / `roadmap.md`; no pending
  item is contradicted by the code.
- No known duplicate implementation of gallery mutation, prompt tail assembly,
  route decode/error shape, or combobox navigation.
- No source file over ~600 lines without a stated reason; the split owners named
  above are at or below their targets.
- `go test ./...`, `npm test`, `npm run build`, `golangci-lint`, and the
  unused-symbol check are green; the 1.0 gate has been exercised on real data.
- The remaining backlog is features/UX/tooling only, with no foundation debt
  that a new feature would have to copy.
