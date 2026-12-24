# UI shell & settings UX redesign (nuxtui)

Purpose: remediate shell/settings UX regressions in `ui/nuxtui`. User-mandated contracts:

1. Horizontal destination nav (chats/library/connections/settings) in the top bar, collapsing into a single hamburger dropdown ONLY below `md` (768px). No dropdown-as-primary-nav on desktop, no sidebar, no ghost-invisible menu triggers.
2. Theme control (light/dark/system) as a top-right selector in the top bar. No single-purpose Appearance settings tab.
3. Profile menu is meaningful: identity/auth status, Account settings link (password change + sessions already implemented via `POST /account/password`, `GET /account/sessions`), conditional sign in/out.
4. `max_concurrency` is not a default-form required option: creation default (4), field demoted to an Advanced disclosure. Adaptive concurrency stays server-owned (`server/internal/generation/stream_retry.go`, defaults enabled in `server/defaults/configs/profile.jsonc:296-311`); no UI exposure.
5. Settings tabs share one scroll-wrapper + section-card component; simple options render as compact single-line rows; no content clipped by caps without internal scroll.

## Verified facts

- Top bar: `src/components/container/AppTopBar.vue` (brand-as-dropdown L19-54, unused `#menu` slot L56, right cluster only `#status`/`#profile` L66-69); `src/App.vue` L133-154, L291-295; menu builders `src/app/menus.ts` (MENU_DESTINATIONS L27-60, MENU_ACTIONS L91-141, `buildTopBarMenuItems` L164-222); palette consumer `components/shell/CommandPaletteDialog.vue:26-27,232`.
- Profile: `components/shell/ProfileMenu.vue` (sign in/out only, no account links); account store actions exist (`stores/account.ts:137-170`) with full UI in `SettingsAccountTab.vue:480-861`.
- Theme: `SettingsAppearanceTab.vue` sole surface; chain `shared/theme.ts` -> `app/color-mode.ts` -> `stores/uiState.ts:152-164` (`setPref('theme')` single write path).
- Settings: 9 tabs, ~8 copy-pasted scroll wrappers + section headers; unused shared primitives exist (`components/config-form/`, `ChatSettingsField.vue`); registry `app/guards.ts:27-39` (`DEFAULT_SETTINGS_TAB='appearance'`).
- Concurrency: required fields `ApiEditor.vue:611-628`, `ConnectionEditor.vue:637-654`; server enforces >=1 (`internal/provider/manager.go:230,258`); effective = min(API, connection) (`server/docs/providers.md:17-21`).
- Caps: settings tabs scroll internally (ok); capped surfaces `StatusPopover.vue:94`, `DialogSurface.vue:62`, `DraggableDialog.vue:43`, `MediaLightbox.vue:345`.

## Phases

### Phase 1 [x] Top bar: horizontal nav + theme selector + profile menu
Files: `AppTopBar.vue`, `App.vue`, `app/menus.ts`, `components/container/types.ts`, `ProfileMenu.vue`, `components/shell/StatusPopover.vue`, new `components/shell/ThemeToggle.vue`, `design/icons.ts`; tests app-top-bar/menus/hotkeys/StatusPopover/ThemeToggle/ProfileMenu/touch-target*.
- Brand: subtle router-link button to `/` (no dropdown/menu aria); nav md+ = outline buttons with primary-subtle active state, `data-app-nav-item`; below md = outline hamburger `data-app-nav-toggle`.
- ThemeToggle: sun/moon/monitor dropdown writing `uiState.setPref('theme')`; ProfileMenu: username + derived auth summary, Account settings -> settings account tab, gated sign in/out.
- StatusPopover trigger: live `bg-success/bg-warning/bg-error` dot + dynamic aria-label from the existing health store; contents unchanged.
- Palette keeps destinations + sign-in/out (`buildTopBarNavItems` + `buildDestinationMenuItems`).
- Deviation: old brand-dropdown quick actions (New chat/palette/help/restore) are not in the top bar; reachable via command palette/hotkeys. Flag for review.
- Verification: typecheck + scoped vitest (incl. memory-router fix for app-top-bar test) + boundary/vendor/design -- all pass.

### Phase 2 [x] Settings: remove Appearance tab, dedupe chrome, vendor layout rows
Files: `app/guards.ts`, `views/SettingsView.vue`, deleted `SettingsAppearanceTab.vue`, new `SettingsTabPanel.vue` + `SettingsSectionCard.vue`, 8 tabs, `ConfigField.vue`, `config-form/types.ts`, `use-profile-config-form.ts`, `QueueSettingsTab.vue`, `CommandPaletteDialog.vue`.
- Default settings tab `scroll`; Appearance tab removed; theme chain untouched.
- Tab bodies = one SettingsTabPanel (single scroll owner); sections = SettingsSectionCard; Regex/Admin use panel without section-card (nested strips own headers; virtualizer/sticky footers preserved).
- All config rows on vendor `UFormField` (`@nuxt/ui@4.13.3` horizontal orientation for inline, vertical stacked): label/help/error/hint via vendor props/slots; badges/Seed/Effective/Reset in the `description` slot; control `w-full max-w-64 shrink-0`. QueueSettingsTab shares the same rows via ConfigField.
- Reset semantics: `canResetField(path)` on the config-form controller -- reset renders only when a draft leaf exists AND (stored baseline exists OR draft differs from inherited effective); click deletes the draft leaf, control re-renders from inherited, button disappears; `aria-label="Reset to inherited value"`. No store/validation changes.
- Verification: typecheck, scoped vitest (config-form/settings/queue/defaults/images/profile-config-core + views/guards), check-vendor, check-design, boundary-lint -- all pass.

### Phase 3 [x] Connections: max_concurrency default + advanced demotion
Files: `ApiEditor.vue`, `ConnectionEditor.vue`, `stores/connections-core.ts` (`DEFAULT_MAX_CONCURRENCY = 4`, applied by empty-draft initializers; validators/builders untouched so value stays always-sent and >=1), `stores/index.ts` re-export; tests `ConnectionEditorsC/D`, `connection-editor-draft`, `connections-core`.
- Field removed from default forms; vendor `UCollapsible` Advanced disclosure (auto-opens on field error; `data-*-advanced-toggle` + kept `data-*-max-concurrency` hooks); ConnectionEditor effective value inside Advanced.
- No adaptive-concurrency UI (server-owned, defaults enabled). No server/wire changes.
- Verification: typecheck, scoped vitest (connections suite + core), boundary-lint, check-vendor -- all pass.

### Phase 5 [x] Adversarial review fixes (all batches landed, full verify exit 0)
Findings from four scoped review passes; every finding fixed or closed:

Top bar (LANDED):
- Chats destination owns `/`+`/chat/` (chat workspace nav highlight restored); mobile dropdown carries `active`+`aria-current` via vendor LinkProps forwarding -- both navs agree, asserted in tests.
- Chat a11y failures were harness-only (missing `RouterLink` mock export + `ThemeToggle` shell stub); no component regression.
- ProfileMenu pushes route via `.catch` helper; shell triggers (ThemeToggle/ProfileMenu/StatusPopover) `variant="outline"`; sync `error` renders red with offline precedence kept; invalid `'synced'` test mock replaced.
- Stale Appearance strings removed from the settings destination; dead exports (`pageTitleFor`, `getMenuDestination`, `MenuDestinationDef`) and 7 unused icon keys removed (grep-gated).

Settings (fix batch LANDED, all gates pass):
- `canResetField` = `isLeafStored(draft, path)` -- any authored leaf revertible; boolean toggle-and-back regression test added; contract comment reconciled.
- `?tab=` query normalized via `normalizeSettingsTab`; tab switches push canonical path form, no query.
- Inline rows: vendor `ui.root` `place-items-center` override (visual-only, not browser-verified).
- Defaults/Images/Queue unified on `SettingsTabPanel` + `SettingsSectionCard` + `:inline` (boundary allows connections -> components/settings imports; components stay put).
- Verification: typecheck, 29 files / 302 scoped tests, boundary/design/vendor checks -- pass.

Connections (fix batch LANDED, all gates pass):
- Advanced disclosure two-way open + auto-open once on error transition; error badge (`color="error"`) on the toggle; manual close while errored sticks.
- `connectionSummary` + ConnectionsPane row meta append `effective concurrency {value}` via the existing `effectiveConcurrency` single owner in connections-core; `connectionOptionLabel` unchanged.
- Tests added: auto-open from closed, sticky manual close, badge, summary/pane row values (cap 2 wins, API 4 beats connection 10, omitted with no cap).

Sweep: no stale identifiers/hooks otherwise; ghost icon-only buttons app-wide are acceptable for in-content secondary actions (policy) -- persistent shell chrome is held to the non-ghost rule.

### Phase 4 [x] Reconcile docs + verify gate
- Docs reconciled across information-architecture/functional-spec/design-system/surface-composition/blueprint/design-rules; stale-claim grep clean; adaptive-concurrency documented as Queue-tab-owned profile rows (accurate to code).
- Capped-surface audit CLOSED by discovery: all `max-h` caps (StatusPopover, DialogSurface, DraggableDialog, MediaLightbox) already scroll internally.
- Full `npm run verify` exit 0 (final run: 236 files / 2554 tests, all check stages, build, mock smoke 1715 checks).

## Decisions & invariants

- Collapse breakpoint `md`; only the destination nav collapses; theme + profile never collapse.
- One menu system (nav md+ / hamburger below); command palette unchanged as a command surface fed from `menus.ts`.
- No duplicated auth/password forms: ProfileMenu links to the settings account tab.
- No new stores; theme reuses the uiState prefs sync chain.
- No hard fixed-width columns in option rows/sections: rows use flex group sections (flexible label/description block, control right at natural width); image/preview elements take one uniform size token across a surface, never differing per-row fixed widths.
- Vendor layout components over hand-rolled markup: option rows/form rows build on `UFormField` (label/help/error/description semantics, horizontal orientation for compact rows) -- no custom div+flex row scaffolding, no bare-div labels; section/card shells stay `UCard`/`SettingsSectionCard`.
- Pre-1.0: remove, do not shim; prune tests of removed behavior.

## Rolling session log

- Session 1: discovery verified all reported regressions + adaptive concurrency present server-side; Phases 1-3 dispatched as parallel scoped implementors and landed: horizontal top nav (collapse <md, buttons-look-like-buttons), top-right theme selector, profile menu (identity + account settings + gated sign in/out), live status dot, settings dedupe on vendor `UFormField` rows with Appearance tab removed, `max_concurrency` default 4 + Advanced disclosure.
- Session 1 review pass (4 scoped explores): fixed dead Advanced toggle + hidden effective concurrency (row meta now shows it), reset-visibility trap (any draft leaf -> Reset), stale `?tab=` URLs, config-tab chrome divergence (Defaults/Images/Queue unified), chat-route nav dead zone, mobile active marker, unhandled ProfileMenu pushes, sync `error` red, non-ghost shell triggers, dead exports/icons; chat a11y failures proved harness-only.
- Full `npm run verify` exit 0 (final: 236 files / 2554 tests, build + mock smoke 1715 checks). Changelog 2026-12-21.
- OPEN (user decisions): (1) old brand-dropdown quick actions (New chat/palette/help/restore) are top-bar-removed, palette/hotkeys only -- restore a persistent New chat control? (2) visual confirmation wanted on compact-row `place-items-center` alignment (structural assert only, not browser-verified). (3) app-wide ghost icon buttons judged acceptable policy for secondary in-content actions -- stricter pass available on request. (4) connection/API editor field widths remain mixed (`sm:w-40/48/64/80`) -- normalization unscheduled, ranked minor by user.
- Entry point for next slice: chat-surface review (user has not yet tested chat aspect).
