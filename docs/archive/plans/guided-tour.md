# First-launch guided tour (low priority)

**Status:** completed (implemented per Interface contract; archived). **Scope:** optional, skippable onboarding for the default UI; no server routes or schema changes expected.

**Intent:** orient a new user to the RP-chat flow in a few short steps: Landing (pick/create universe, scenario, connection, chat) -> chat workspace (bottom-anchored stream, jump-to-latest, composer Send/Stop/Stop & Send, slash commands/quick replies) -> rails (Party/Lore/Queue, Notifications/Media) -> settings overlay/close -> connections quick-switch. Progressive disclosure; never blocks sending or setup.

**Rules:** preference `ui.prefs.tourSeen` owned by the UI-state store; replayable from Shortcuts/Help/Settings; pointers to real controls with reduced-motion and Esc/Skip support; no fake screenshots, no new dependency; tests for seen/skip/replay helpers; mock parity unchanged.

**Phases:** [x] (1) design spec + preference/helper/tests; [x] (2) minimal vendor-component tour steps (Popover + Button) for landing/chat/composer/rails/settings; [x] (3) replay entry + docs update. Low priority after remaining remediation polish.

## Interface contract

### Preference + hydration gate

- `ui.prefs.tourSeen`: boolean row, key `tourSeen`, scope `ui`, default `false`. Owner: `ui/default/src/stores/uistate-core.ts` (`PrefsState`, `PREF_KEYS`, `DEFAULT_PREFS`, `mergePrefs`). Written only through `useUiStateStore.setPref('tourSeen', true)`; no second pref store, no localStorage/sessionStorage/Dexie access from components.
- Hydration marker (sync layer owns): `META_UI_STATE_HYDRATED = 'uiState:hydrated'` in `ui/default/src/sync/db.ts`. Worker `refreshAuth` deletes it before every `readUiState({ replace: true })` read and on the non-authenticated path, and sets `Date.now()` only after the read succeeds. Facade exposes `sync.observeUiStateHydrated(): Observable<boolean>` (meta marker present and numeric); `useUiStateStore` exposes `hydrated` computed from it (initial false). Auto-start requires `hydrated && !prefs.tourSeen`; never act on merged default prefs before hydration.
- `clearProfileCaches` does not preserve the marker (already drops unknown meta keys).

### Pure step registry (`ui/default/src/components/shell/tour-steps.ts`)

No Vue/store/sync imports; pure data + selectors + DOM lookup helper.

```ts
export type TourScope = 'landing' | 'chat';
export interface TourStep {
  id: string;
  scope: TourScope;
  title: string;
  body: string;
  /** CSS selectors tried in order; first match is the pointed-at real control. */
  selectors: readonly string[];
}
export const TOUR_STEPS: readonly TourStep[];
export function tourScopeOfRoute(routeName: string | null | undefined): TourScope | null;
export function tourStepsForRoute(routeName: string | null | undefined): TourStep[];
export function resolveTourStep(steps: readonly TourStep[], stepId: string | null): TourStep | null;
export function nextTourStepId(steps: readonly TourStep[], currentId: string | null): string | null;
export function prevTourStepId(steps: readonly TourStep[], currentId: string | null): string | null;
export function resolveTourTarget(
  selectors: readonly string[],
  root?: Pick<Document, 'querySelector'>,
): Element | null;
```

- Contextual scopes: landing route -> `landing` scope; chat route (`/chat/:id`, including settings overlay opened over it) -> `chat` scope; any other route -> `null` (no steps; session stays active until Done/Skip). Step order is contextual per scope.
- `resolveTourStep` returns the requested id when it belongs to `steps`, else `steps[0]` (so navigating into another scope while active resumes at that scope's first step), else `null`. `nextTourStepId`/`prevTourStepId` return `null` at boundaries (Next on last => finish; Back on first => disabled).
- Landing steps: `landing-new-chat` (target `section[aria-label="New chat"]`), `landing-explorer` (target `section[aria-label="Chat explorer"]`).
- Chat steps: `chat-stream` (targets `[aria-label^="Jump to latest messages"]` -- matches the always-present context-bar jump control and the `(N new)` pill, `[role="log"][aria-label="Chat history"]`), `chat-composer` (`section[aria-label="Message composer"]`), `chat-slash` (`[role="group"][aria-label="Quick replies"]`, `textarea[aria-label="Message text"]`, `section[aria-label="Message composer"]`), `chat-rails` (`#app-rail-left`, `#app-rail-right`, `button[aria-label="Toggle left rail"]`, `button[aria-label="Toggle right rail"]`, `aside[aria-label="Left rail"]`), `chat-connection` (`[aria-label="Chat connection quick switch"]`, `[aria-label="Chat connection"]`), `chat-settings` (`[aria-label="Open chat settings"]`). Verify every selector against the live templates before finalizing; use existing ids/aria/class attributes only (no new anchors).
- Copy is concise, present-tense orientation text (one title + 1-2 sentence body); mentions Send/Stop/Stop & Send, slash/quick replies, rails tab sets, quick switch, chat settings overlay behavior (close returns to workspace).

### Tour store (`ui/default/src/stores/tour.ts`, Pinia setup store id `tour`)

```ts
export const useTourStore = defineStore('tour', () => {
  const active = ref(false);
  const stepId = ref<string | null>(null); // null => first step of current scope
  let autoChecked = false;
  function maybeAutoStart(): boolean;      // once; requires ui.hydrated && !ui.prefs.tourSeen && !active
  function start(): void;                    // manual replay: active=true, stepId=null, autoChecked=true
  function goTo(id: string | null): void;    // stepId=id
  function finish(): Promise<boolean>;       // close + ui.setPref('tourSeen', true)
  function skip(): Promise<boolean>;         // alias of finish (Skip and Done both persist seen)
  function dismiss(): Promise<boolean>;      // shell Escape: skip semantics
  function reset(): void;                    // close without writing (logout/unmount/server-side seen), autoChecked=false
  return { active, stepId, maybeAutoStart, start, goTo, finish, skip, dismiss, reset };
});
```

### Overlay (`ui/default/src/components/shell/TourOverlay.vue`)

- Mounted once in `ShellLayout`; reads `useRoute`, `useTourStore`, `useUiStateStore`; computes scope/steps/current step via `tour-steps.ts`.
- Non-blocking orientation pointer: vendor `Popover` (never a modal/backdrop, never opens settings or mutates layout; never steals focus, no `autofocus` in card) anchored to the resolved real control element (`show(new Event('tour'), target)`; call `alignOverlay()` after each show). When no selector resolves, anchor the card to `document.querySelector('#app-main') ?? document.body` without highlighting.
- Popover binding: `:dismissable="false"`, `:close-on-escape="false"` (so clicking real controls while touring never hides it; Esc stays in ShellLayout's chain + card-local `@keydown.esc.stop.prevent="onDismiss"`), `append-to="body"` default; label the dialog root (`pt.root` `aria-label="Guided tour"` / `aria-modal="false"` where pass-through allows). Handle Popover's internal scroll/resize hide via `@hide` -> re-anchor when tour is still active (guard against own unmount; do not loop).
- Highlight: on step/route change resolve target via `resolveTourTarget`, add class `tour-highlight` to that element, remove from previous; remove on close/unmount. Style is a plain ring using semantic token (`outline: 2px solid var(--p-primary-color); outline-offset: 3px; border-radius: ...`) with no animation/transition (reduced-motion safe).
- Card: vendor `Button`s only; title, body, step count (`Step N of M`, `aria-live="polite"`), actions Skip tour (always), Back (disabled on first), Next / Done (last step => `finish`; else `goTo(nextId)`). Card container is layout only with semantic tokens (`--p-content-*`, `--p-text-*`); width constrained `min(21rem, calc(100vw - 2rem))`; no raw palette colors, no hand-rolled buttons.
- Watchers: (a) on `[ui.hydrated, ui.prefs.tourSeen]` immediate: if seen -> close an active tour via `reset()` (covers another window finishing or late hydration), else `maybeAutoStart()`; (b) on `[currentStep.id, route.fullPath]` (flush post): await `nextTick`, resolve target, update highlight, show + align Popover; if no active step hide/unmount card. Route changes do not end the tour; `onBeforeUnmount` clears the highlight class and calls `reset()` (shell unmount = logout).

### Replay entry + shell wiring

- `ShortcutHelp.vue` (existing Help surface reachable from `?`, user menu, Spotlight): add emit `replay-tour` and a secondary "Replay tour" vendor `Button` row inside the dialog content (after sections; `Divider` before it). Keep existing `update:visible` behavior.
- `ShellLayout.vue`: import `TourOverlay`, `useTourStore`, `tourScopeOfRoute`; mount `<TourOverlay />` after `ShortcutHelp`; handle `@replay-tour="startTourReplay"` where `startTourReplay` closes help + spotlight, closes the settings overlay when open, navigates to `/` when the current route scope is null (`void router.push('/')`), then `tour.start()`. Global Escape chain gains a final `else if (tour.active) void tour.dismiss();` branch (after overlay state). Route-change watch does not reset the tour.
- Do NOT add a `NAV_ACTIONS` entry or new nav destination (registry shapes are tested).

### Tests, mocks, smoke, docs

- `src/components/shell/__tests__/tour-steps.test.ts` (Node): id uniqueness, non-empty title/body/selectors, scope mapping (landing/chat/other/null), filtering, resolve fallback/nearest scope, next/prev boundaries, `resolveTourTarget` first-match/no-match with a fake querySelector root.
- `src/stores/__tests__/tour.test.ts`: mock the uiState store (reactive `{ hydrated, prefs: { tourSeen }, setPref }`); cover hydration/seen gating, start-once, replay after seen, goTo, finish/skip/dismiss persisting `tourSeen: true`, reset allowing later auto-start.
- Extend `src/stores/__tests__/uistate-core.test.ts` for `tourSeen` (default false, merge true, non-boolean ignored, `PREF_KEYS` includes it).
- Update existing sync mocks that create `useUiStateStore` fakes (`stores-smoke.test.ts` and any `vi.mock('@/sync', ...)` lacking `observeUiStateHydrated`; verify catches remaining).
- Update `src/components/__tests__/a11y-shell.test.ts`: mock `TourOverlay.vue` and add `useTourStore` to its `@/stores` fake (inactive `{ active:false, dismiss:vi.fn(), start:vi.fn() }`); keep existing shell tests green. Add a ShortcutHelp replay test only if a ShortcutHelp test file already exists; otherwise skip.
- `ui/default/tests/smoke.spec.ts`: dismiss the first-launch tour right after login via a short-timeout catch helper clicking "Skip tour" (Playwright locator wait, no sleeps); smoke must still complete.
- Docs: `ui/default/docs/functional-spec.md` (shell bullet for the contextual non-modal tour, pref `tourSeen`, Esc/Skip/Done, replay from the Shortcuts/Help dialog, no blocking) and `ui/default/docs/blueprint.md` (shell layers + tour store + `observeUiStateHydrated` hydration marker). Leave root `docs/plans/*` and changelog to the orchestrator.
