# Clean-room remediation and design reconciliation

**Status:** active (plan revised from old-design intent extraction; awaiting sign-off on Phase 0 decisions). **Scope:** reconcile implementation with purpose-based design; every item maps to an anchor aspect. Old docs were used as product-intent input only, filtered through the anchors and current design invariants. Known old defects/contradictions are explicitly excluded.

## Anchor aspects (decision filter)

Canonical home: `docs/DESIGN.md` + root `AGENTS.md` (updated in this pass).

1. **RP chat LLM (SillyTavern-class reference):** cards, greetings, swipes/regenerate/branch/continue, lorebook/author notes, prompt presets, connection profiles; local-first with optional multi-user.
2. **Prefix-first prompt engine:** structural prompt order, scope IDs, budgets, cache keys, response chains; cache identity = base URL + secret account + model + cache-affecting variant (never connection row id, never sampling/limits, never connection scroll); anything changing prefix identity is explicit and safe mid-chat.
3. **Generalized insertion foundation (scope-joining):** one insertion spec (description/compressed render, keywords/triggers, priority/order, surfaces/scope, transient/budget, recursion) shared by lorebook entries, character sheet blocks, author/starred notes; per-variant defaults + hidden advanced overrides; instruction sets are structural instructions, not entries.
4. **Party model:** user + LLM party members from character sheets; LLM members second-class in turn management (stages/reactions beside primary; never open/advance a turn); roster chat-owned; card cast seeds new-chat roster; chat can append party/universe instruction text.
5. **Regex command system:** flexible deterministic non-blocking automation (slash/regex/quick replies/generated commands) replaces tool calling; provider tool calling is future optional adapter only.
6. **Multi-window sync:** one SharedWorker + Dexie + Pinia layer owns transport/streams/outbox/validation/writes; components read models and enqueue intents; snapshots rebuild; deltas materialize once; all mutations durable through outbox.
7. **Chat ergonomics (standard chat-LLM UX):** bottom-anchored stream (pinned start; auto-scroll only while pinned; upward scroll unpins immediately even mid-stream; send re-pins; jump-to-latest pill with new-content count); single scroll owner; rails as tab sets; context bar; one editor action region; every surface exposes close/back; light/dark covers full canvas; complexity hidden but every capability reachable.
8. **Cards micro-to-macro:** universe card (instructions/post/scenarios/greetings/cast/lorebook/regex/gallery) with scenario overlays carrying `image_style` bias and greeting sets (scenario switch appends opener as boundary or replaces tail, never stacks); reusable character sheets.

## Decisions (recommended from aspects + old design intent)

| ID | Decision | Recommendation |
|---|---|---|
| D1 | Auth single/multi semantics | Single default: first setup creates passwordless admin; loopback clients auto-enter; `CanSwitchToMulti` requires passwords; multi->single picks active-admin account, revokes other sessions, preserves other data dormant; last-active-admin invariant unchanged; promote/demote via account PATCH. |
| D2 | Connection roles/defaults | Capability-level profile defaults: normal chat (new-chat preselection only, never silent server fallback), party text (response+generation keys together), universe reaction (optional), image, image text, guided (existing real key). Chat `connection_id` = live override (clear restores profile default, missing default blocks with inline warning, never silent substitute). Quick switch visible in composer/header with lock during active text job; full editor deep-link; cache identity rules documented. |
| D3 | Card fields | `Scenario.ImageStyle` stays and is wired as a layered image-style bias (built-in -> profile image -> scenario image_style -> target connection -> chat override). `CastRow` wired as new-chat party roster seeding from card cast. `PartyExample`: drop unless a card-level party example owner is confirmed (profile `prompting.party.example` owns party example). `Character.SheetData.Config`: drop (no consumer). |
| D4 | Scenario scope | Remove scenario `scope` field/control/resolver; scenarios always apply to the chat they are selected in; surfaces stay on lore/promptbook/instruction sets/card scopes. |
| D5 | Guided generation | Universe-level workflow: stepper/chaining universe -> scenarios -> greetings (+ character); host-draft context sent identically to preview and generation; stale-host guard disables Finish; closing keeps session requests; accepting one never waits on another; defined merge targets; diagnostics; never writes server (host Save only). |
| D6 | Debug/admin | One Debug owner (settings page; diagnostics surface reachable from it and from chat/turn); capabilities: payload preview/context inspector (budget + lore activations, read-only with explicit refresh), debug toggles, connection test, client-safe diagnostics bundle/state dump; opt-in capped stored-request capture/replay only if scoped; admin pages System/Compression server/Companion/Backup/Users/Audit with destructive-confirm/safe-outcome semantics; Audit page added (API/store exist). |
| D7 | Starred notes | Pinning system over chat G1 lorebook entries for easy access (no arbitrary fixed cap). Quick-create makes a transient, ignore-budget, every-turn G1 entry placed in the tail so edits never affect the prefix cache (editable scratchpad); it can be promoted/integrated as normal lore by clearing the transient/always-on overrides. Dangling pins resolve `missing` and are remove-only; no second content store. |
| D8 | Profile defaults/reset | Add default lorebook attachment list alongside default promptbook; profile reset preserves API credentials/secrets and restores shipped defaults; verify UI-state wipe intent. |

## Phase 0 - Design intent restoration and doc reconciliation

- `docs/DESIGN.md` + root `AGENTS.md`: anchors restored (done).
- Design pages updated to own the intended behaviors above:
  - Insertion foundation + per-variant defaults (`prompting-lore.md`, `libraries-sharing.md`, `functional-spec.md`): character `description` enabled/every-turn/chat+active-party; `notes` transient + fuzzy `{{self}}` + chat-only; extra entries same lore pipeline; `personality`/`example` party-generation-only; author/starred notes are pins + quick-create scratchpad entries over the same foundation (transient/ignore-budget/every-turn tail entry; no fixed cap; promote to normal lore by clearing overrides).
  - Scenario overlay (`libraries-sharing.md`, `chat.md`, `prompting.md`): image_style layering; scenario-switch greeting boundary/replace rules; scope removal.
  - Guided (`guided.md`, `functional-spec.md`): stepper/chaining, host context parity, stale-host, merge rules, session lifecycle, diagnostics.
  - Connections (`providers.md`, `configuration.md`, `glossary.md`): role list, cache identity split/not-split, override/default/clear, quick-switch access; remove legacy role names.
  - Party (`party.md`, `configuration.md`): cast seeding, chat-level append instruction text, overrides (profile replaces, chat appends, clear restores).
  - Profile defaults (`configuration.md`, `defaults-seed.md`, `functional-spec.md`): default lorebook attachments, reset credential preservation.
  - Chat/UI (`functional-spec.md`, `blueprint.md`, `ui-editor.md`): rail tab sets, context bar, main-bar/global-menu ownership, one editor action region/footer, settings shell, debug surface, bottom-anchor contract, surface reachability.
- Fix contradiction register: chat Compression tab claim; Audit-present claim; per-surface persistence/host choice; greeting picker; chat connection clear-to-inherit; `prompting-lore` naming `description`/`content`; `blueprint` Chart/media-strip/status/D-xxx; `docs/AGENTS.md` `docs/subsystems` mismatch; folder AGENTS duplication; index live plans in `PLAN.md`; remove legacy-oracle wording from present-tense design pages.
- Do-not-import list (old contradictions/defects): parallel party jobs; dual display streams; 48000 MCW fallback; non-corpus "BM25"; partial-write bundle semantics; in-app floating window manager; named theme variants/contrast/custom CSS; old Lit/Mantine selectors and config keys; old security limitations; fake old scoring/vector fields.

## Phase 1 - UI shell, editor contracts, and defect classes (UI-only)

- **Flex/scroll collapse:** `.u-scroll-y > * { flex: 0 0 auto; }` + row guards; fixes all vulnerable Textarea sites and compressed list rows.
- **Vue wiring/state:** `SettingsView` `:key` + bounded KeepAlive + retry keying; `RouterView` key for chat param change; preserve editor sections/tab state (`v-show`/Tabs, no remount); `JsonFormEditor` watch; `SurfaceHost` key/context; tag watchers; guided reopen state; scenario reorder keeps expansion.
- **Theme:** replace all non-flipping `--p-surface-0/50/100` backgrounds + fixed red/yellow palettes with semantic tokens (`--p-content-*`, `--p-message-*`); dark `color-scheme`; remove stale drawer CSS.
- **Shell/IA (vendor-first):**
  - Single nav destination registry feeding header/GlobalMenu/Spotlight/settings/hotkeys; desktop flat header nav via `Menubar`/`Toolbar`, collapsed below breakpoint; remove duplicate Settings/Shortcuts/theme/logout/label collisions; Spotlight admin tabs with gating; AccountPage users link gated.
  - Rails as tab sets with counts/badges, single instance, keep-alive, popout placeholder/restore; context bar (turn ordinal/branch/sync, history/turn count, jump-latest, rail toggles with badges); main-bar chat actions (New chat/Search/Branch/Chat settings/Export/More priority model); settings overlays shell without remounting workspace.
  - Settings persistent top-right close/back + route-leave dirty guard; clean-editor close/back/Escape; vendor replacements per replacement map (`PanelMenu`/`Tabs` for settings + library/editor section nav, `DataTable`/`VirtualScroller`/`Listbox` for collections/lists, `Accordion`/`Panel` for disclosures, `SelectButton` for segmented toggles, `FileUpload` for raw inputs, `Message`/`InlineMessage` for alerts, `useConfirm` for simple confirms, `Popover`+`Listbox` slash menu, Spotlight `Listbox`); update kitchen sink; add lint guard for hand-rolled primitive drift.
  - Shared settings/editor shell: one sticky action region per page/surface (dirty indicator, Cancel dirty-only, Save, secondary commands, separated destructive, inline error + Retry; conflict Reload/Overwrite only on 409) replacing per-page save buttons.
  - Surface reachability: context inspector/turn detail/extensions/debug open from turn/chat/debug flows.
- **Forms/pickers:**
  - Shared scope picker: `:show-toggle-all="false"` or labelled header + explicit "All surfaces" mapped to `[]` across lorebook/scenario/instruction/promptbook; fix chat connection filters (`type==='chat'`) in composer/chat settings/party member; `prompting.promptbook` reads in PromptbookEditor + LandingView; remove `chat_defaults` mock seed; greeting picker on Landing; chat-settings override kind from chat schema (InputNumber/ToggleSwitch), Regex tab included.
  - Lorebook/character shared entry editor (Phase 2 foundation): live key/title, concrete Position default + help, trigger groups Turn / Keyword (fuzzy + match window + BM25 nested) / Probability, probability placeholder/help, priority sort direction, hidden-populated fieldsets, duplicate heading, `data-field` ids; scenario editor Instruction/Post textarea fixed via flex; remove scenario scope; scenario image_style editor + switch rules; universe Advanced/Example text moved to prompt examples; `party_example` per D3.
  - Settings completeness: Audit page; debug page/surface per D6; per-surface UI-state persistence wired or removed; structured editors for raw-JSON profile domains (`prompting.scene/party/universe/image`, `history.*`); guided entry points from create flows; dead store/API cleanup or wire (guided catalog, countTokens, stepUp UI, unused list APIs); profile default lorebook attachments UI; connection roles/defaults UI + composite navigator/cache grouping + quick switch.
- **Chat ergonomics:** verify/implement stream bottom-anchor contract (already partly in ChatHistory), unpinned jump pill count, live-tail stage states/progress, broken-pipeline R5, disabled action + Stop menu logic, reuse Message components.
- **Guided UI:** split view + stepper/chaining/context selector/merge target UI per D5 (contract work in Phase 2).

## Phase 2 - Insertion foundation, cards/scenarios, guided (server + contracts + UI)

- **Insertion foundation:** unify character entries/sheet blocks with `lore.Spec` (surfaces/scope/match/recursion/priority/transient); resolver maps `Personality`/`Example`/notes/description correctly with variant defaults; author/starred notes reference semantics (D7); shared editor variant; docs; regenerate contracts/docs.
- **Cards/scenarios:** wire `Scenario.ImageStyle` layered bias into image pipeline; scenario-switch greeting boundary/replace; cast seeding into new-chat roster; drop/confirm `PartyExample`; drop `SheetData.Config`; remove scenario scope across schema/resolver/docs/guided; fix chat settings validation parity and lore strict-key validation; fix promptbook legacy keys and preset `note`.
- **Guided:** DTO/payload `context`, preview==generation formatter parity, `next_kinds` stepping, artifact summarizers vs shipped schemas, merge targets (scenario/greeting target selection, append/replace, created_by/version/note), session/request persistence across close, no lost job-opened results, stale-host guard, tests.
- **Party:** chat-level append party/universe instruction overrides; new-chat cast seeding; verify dropped nuances (parent_ids order, empty-main suppresses reactions, stage progress counts).
- **Dead/cleanup:** remove `cache_hints` duplicate cache owner; scroll.Payload legacy lore summary fields/`CommitSeq`; `ExtensionDefinition.Prompt.Section`; guided DTO truncation naming; regenerate generated docs/contracts/mocks.

### Scroll/prefix engine targeted fixes (implementation audit)

Verdict: architecture sound (single pipeline/owner, structural order, prefix identity/exclusions, per-scope entries, invalidation/response-chain gating pass); targeted fixes, no refactor.

- **Rendering:** `final_role` rewrite is inert when `Payload.Main` is appended after final instruction (`render.go:61-77`, `generation/prompt.go:150-161`, `profile.go:78-79`); add test with non-empty main.
- **MCW enforcement:** append/transient path can exceed MCW silently; `TrimInfo.Over` discarded (`engine.go:592-632,1114-1167,1451`, `profile.go:315,368-428`); unbounded transient under `allow_overage`/uncapped lore; main text not included in trim. Required behavior: appends during normal turns that would exceed MCW trigger a rebuild; transient/lorebook entries that cannot be trimmed and force overage also trigger a rebuild; if the rebuilt prompt still cannot fit, error/warn explicitly (never silent). Rebuild-turn (RBT) cadence triggers and append budget terms remain distinct. Document and test the budget regimes: configuration error (MCW unresolved/non-positive), hard-minimum error (instructions + `CT` + `ignore_budget` lore + recent-round retention floor `floor(recent_rounds/2)` cannot fit MCW; names components), tight-context warning (mandatory fits, `AT` ~0 -> rebuilds every turn, usable), normal operation (several turns of appends between rebuilds).
- **Zero budget semantics:** `ResolveLoreSettings`/`resolveBudgetConfig` rewrite explicit `0` to defaults (`transient_percent`, `append_percent`, `recent_rounds`; `budget.go:133-149,185-190`); explicit zero must disable that budget.
- **Ignore-budget force-include:** `ignore_budget` is the explicit force-into-context flag for high-importance insertion entries: hard insert in baked/transient/append selection, exempt from the regular lore pool, append cap and lore trimming, always counts in `LB` and MCW (tight-context/rebuild/hard-error regimes apply), never silently dropped. Rebuild selection (`lore/budget.go:218-248,265-275`) vs append cap/transient (`engine.go:905-938,1009-1045,1082-1098,1143`) currently diverge (append cap/transient subtract ignore-budget usage, rebuild does not); duplicated append-cap owner. Fix: parity across rebuild/append/transient, ignore-budget excluded from cap accounting, single append-cap owner, tests.
- **Current-turn hard budget:** `currentTurnTokens`/volatile group accounting undercounts current assistant rows/main and double-counts previously committed main via pending (`main.go:118-128,144,193-203`, `allocate.go:173-199,248-281`, `engine.go:577,593`).
- **Macro/regex ordering:** design says request rules after macro expansion, before trimming/token count; code trims/counts before `RenderMessages` expansion/rules (`prompting.md:30` vs `profile.go:309-315`,`render.go:129-141`); align and test token accounting after expansion/regex.
- **Input validation:** unknown `ProfileKind`/surface/`MainKind` silently degrade instead of rejecting (`types.go:28-34`, `grouping.go:189-194`, `profile.go:156-158`, `main.go:20-25`, `prompt_dto.go:41-48`); reject at HTTP/validator.
- **Profile scroll overrides:** `scroll.connection.budget/cache` editable in profile catalog but ignored (`space/manager.go:321`, `prompt_resolve.go:485-509`); wire resolver or remove from profile schema.
- **Preview parity:** party previews skip execution decoration (`space/prompt.go:280-291` vs `generation/phases.go:444-451`, `prompt.go:281-308`); share the formatter.
- **Edge fixes:** pending baked lore becoming transient/surface-excluded leaves stale baked state (`engine.go:1025-1045`); advanced percent shares <=1 mis-scaled (`budget.go:223-248`).
- **Docs drift:** preview cache-hint wording (`prompting-cache.md:32`), recent-round floor wording (`prompting-lore.md:52` vs `prompting-scroll.md:13`), character notes scope chat-only (`contributors.go:371-378` vs `prompting-lore.md:20`), blank dropped-entry names (`lore/budget.go:337-345`), image scenario `{{self}}` not expanded, `PromptPayloadResponse` metadata omission; scenario scope removal per D4.
- **Tests to add:** final_role+main generation render; append/transient MCW overflow cases; explicit zero settings through resolver; ignore-budget parity rebuild vs append/transient; current-turn/volatile overflow + pending double-count; invalid profile/surface/main HTTP rejection; profile scroll override resolution; preview party parity; advanced shares <=1; pending baked lore transient/surface edges; request macro/regex vs trim/token ordering; party scopes share prompt cache key with isolated chains; connection scroll override/fallback; compression-off summary/edits invalidation; payload response metadata; budget regimes (hard-minimum error, tight-context warning + rebuild-every-turn still usable, normal operation with several append turns before rebuild).

## Phase 3 - Connections, auth modes, profile defaults

- **Auth modes (D1)** per server+UI: passwordless single setup, loopback auto-session, mode-aware guards/setup/login, switch both ways with remediation, admin invariant, invitations/session behavior, mock, tests.
- **Connections (D2):** capability default roles + resolver + chat override/live clear restore semantics (block when no default), promptbook.refs inheritance consistency, cache identity rules in docs + cache-group UI, quick-switch components, connection delete/reference guards, error states; role list generated from real keys.
- **Profile defaults (D8):** default lorebook attachments seed/UI/reset; preserve credentials/secrets on reset; verify UI-state wipe intent.

## Phase 4 - Sync layer correctness (foundation invariants)

- Complete outbox coverage for mutations or explicit non-outbox classification; expose retryFailed/discardFailed + UI recovery; fix stopAndSend cancel ordering (cancel applied immediately, separate group); preserve outbox/drafts on auth expiry/logout; remove non-reactive parallel store caches (extensions, lorebook entries, party/starred, settings admin/backups/shared, guided catalog) in favor of records/liveQuery; resync snapshot must not drop paged history; stream commit updates chat summary; worker boot retry/reset + auto re-handshake; move resync triggers out of Pinia to worker/reducer; UI-state scope replace bug + malformed feed cursor; rehydrate pending sends; theme pref via `ui.prefs`; tests for worker/worker-client/boot/feed + two-window smoke; error boundaries.

## Phase 5 - Mock and verification enforcement

- Generate mock defaults snapshot from server docsgen; strict mock validation owned by `mock-contract.mjs` (strict responses/key sets, profile/system schema validation, regex checks, registered chat keys + connection refs, strict connection scroll/party/options, card regex/extensions, guided artifacts); fix legacy fixtures/handlers; put `mock:smoke` into `verify`; negative tests.

## Phase 6 - Deferred / low priority

- First-launch guided tour (design note + low-priority implementation plan).
- Stored-request capture/replay (D-083) if scoped; deferred admin affordances remain in the decision register.

## Verification

- Phase 0: docs structure/link checks; no legacy-oracle wording in present-tense design pages.
- Phase 1: UI `npm run verify`; targeted component tests (settings nav, theme token audit, editor state, picker All, scroll pin); one browser smoke; built-UI visual check.
- Phase 2: server `scripts/verify.*` + UI `npm run verify` + contracts/docsgen regen; targeted API tests.
- Phase 3: auth/connection API tests + UI verify.
- Phase 4: sync unit + new worker/boot/feed tests; mock smoke; two-window peer smoke.
- Phase 5: `mock:smoke` in verify with strict negative tests.
- Global gates: no `promptbook_refs`/`chat_defaults` legacy keys; no `AGENTS.md` in bundles; clean `git status`.

## Touched files

`docs/DESIGN.md`, `AGENTS.md`, `docs/plans/remediation.md`, `docs/plans/PLAN.md` (Phase 0); per-phase work across `ui/default/src/**`, `ui/default/docs/**`, `ui/default/scripts/**`, `server/internal/**`, `server/docs/**`, `server/defaults/**`, `docs/generated/**`, tests.
