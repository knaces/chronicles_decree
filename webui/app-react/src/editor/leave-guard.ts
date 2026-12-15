// P4A leave-guard adapter (ui-editor-shell.md 4.7, 4.8, 12.1 A-5/A-8).
//
// This is the only module that installs the guard: `dirty-guard.ts` owns the
// registries and the decision functions, `dialogs.tsx` owns the sheet, and this
// adapter is the one place the two meet. Every close path in
// `EDITOR_CLOSE_PATHS` resolves through one of the request functions below,
// which all end in `assertCanLeave`/`assertCanLeaveAll` -- never in a second
// dialog vocabulary.
//
// Invariants:
// - One sheet at a time: `guardLock` makes a second request join the in-flight
//   decision instead of stacking a dialog on top of it (4.7, risk "deadlock").
// - A dirty surface is never discarded silently: every path asks, and a
//   save failure resolves to Stay (4.7).
// - `setLeaving(true)` (or the flag's own lifetime around a performed close)
//   makes the guard and the unload listener no-op, so a surface unmounting its
//   own registration cannot re-enter the sheet it just answered (4.7, A-8).
//
// Host status: the tab registry (`close`/`move`) and `switchUi` call these
// seams today, and `installEditorLeaveGuard` installs the router blocker, so
// settings-nav / Back-Forward / app-route navigation (3/4/5) resolve here too.
// The app menu, popout transport, and collection workspace entries stay the
// documented seam those hosts call.

import { createElement as h, useSyncExternalStore } from "react";
import type { ComponentType, ReactElement, ReactNode } from "react";
import { Stack, Text } from "@mantine/core";
import { registerNavigationBlocker } from "../host/router";
import { discardGuard } from "../shell/dialogs";
import {
  assertCanLeave,
  assertCanLeaveAll,
  isTabDirty,
  setLeaveGuard,
  setMultiLeaveGuard,
} from "../shell/tabs/dirty-guard";
import type { LeaveContext, LeaveDecision, MultiLeaveContext } from "../shell/tabs/dirty-guard";

/** One row of plan 4.7; the tests use the table as the coverage checklist. */
export interface EditorClosePath {
  n: number;
  id: string;
  label: string;
  /** The seam the host calls for this path. */
  entry: string;
}

export const EDITOR_CLOSE_PATHS: readonly EditorClosePath[] = [
  { n: 1, id: "header-close", label: "Header Close", entry: "requestLeave" },
  { n: 2, id: "escape", label: "Esc", entry: "requestLeave" },
  { n: 3, id: "settings-nav", label: "Settings nav", entry: "requestNavigation" },
  { n: 4, id: "browser-back-forward", label: "Browser Back / Forward", entry: "requestNavigation" },
  { n: 5, id: "app-route", label: "App route", entry: "requestNavigation" },
  { n: 6, id: "tab-close", label: "Close a window-hosted tab", entry: "assertCanLeave" },
  { n: 7, id: "page-to-window", label: "Page -> window transfer", entry: "assertCanLeave" },
  { n: 8, id: "window-popout", label: "Window expand / pop out", entry: "assertCanLeave" },
  { n: 9, id: "popout-user-close", label: "Popout closed by the user", entry: "handlePopoutUserClose" },
  { n: 10, id: "popout-master-close", label: "Popout closed by master", entry: "handlePopoutCloseRequest" },
  { n: 11, id: "switch-ui", label: "Switch UI", entry: "assertCanLeaveAll" },
  { n: 12, id: "reload-close", label: "Reload / browser close", entry: "installDirtyCountUnloadGuard" },
  { n: 13, id: "logout", label: "Logout", entry: "assertCanLeaveAll" },
  { n: 14, id: "collection-selection", label: "Collection selection change", entry: "requestSwitch" },
  { n: 15, id: "delete", label: "Delete succeeds", entry: "force" },
];

const SAVE_ALL_FAILED =
  "Saving stopped at the first draft that could not be saved. That draft is still open.";

const NOOP = (): void => {};

let leaving = false;

/** Set by the shell while it performs a close, so nothing re-asks on unmount. */
export function setLeaving(flag: boolean): void {
  leaving = flag;
}

export function isLeaving(): boolean {
  return leaving;
}

let activeSheet: Promise<unknown> | null = null;

/**
 * One sheet at a time. A second request joins the live decision (the exact same
 * promise) instead of opening a dialog on top of it. The run starts on a
 * microtask so the lock is already published before the sheet can open.
 */
function withGuardLock<T>(run: () => Promise<T>): Promise<T> {
  if (activeSheet) return activeSheet as Promise<T>;
  const sheet = Promise.resolve()
    .then(run)
    .finally(() => {
      if (activeSheet === sheet) activeSheet = null;
    });
  activeSheet = sheet;
  return sheet;
}

/** The single-surface sheet: Save / Discard / Stay, plus Review when invalid. */
function openSingleSheet(context: LeaveContext): Promise<LeaveDecision> {
  // A close this module already answered is in flight: answer Leave without a
  // second sheet, so a surface unmounting its own registration cannot re-enter.
  if (isLeaving()) return Promise.resolve<LeaveDecision>("leave");
  return withGuardLock(
    () =>
      new Promise<LeaveDecision>((resolve) => {
        let settled = false;
        const settle = (decision: LeaveDecision): void => {
          if (settled) return;
          settled = true;
          resolve(decision);
        };
        const save = context.save;
        discardGuard({
          surfaceTitle: context.title,
          canSave: context.canSave ?? save !== undefined,
          saveReason: context.saveReason,
          saveError: undefined,
          onSave: save
            ? async () => {
                try {
                  await save();
                } catch {
                  // Save failure resolves to Stay: the sheet stays open and dirty.
                  return false;
                }
                settle("leave");
                return true;
              }
            : undefined,
          onDiscard: () => settle("leave"),
          onStay: () => settle("stay"),
          onReview: context.onReview
            ? () => {
                context.onReview?.();
                settle("stay");
              }
            : undefined,
        });
      }),
  );
}

/** Mutable state the multi sheet body reads; only a save failure writes it. */
interface SheetStatus {
  getSnapshot(): string | null;
  subscribe(listener: () => void): () => void;
  fail(surface: string): void;
}

function createSheetStatus(): SheetStatus {
  let failed: string | null = null;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => failed,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    fail(surface) {
      failed = surface;
      for (const listener of [...listeners]) listener();
    },
  };
}

/**
 * Mantine components are polymorphic, which `createElement` cannot infer; this
 * file is `.ts`, so the sheet body names the two it needs through one narrow
 * prop shape rather than pulling in a `.tsx` sibling.
 */
type UiProps = { children?: ReactNode } & Record<string, unknown>;

const StackBox = Stack as unknown as ComponentType<UiProps>;
const TextBox = Text as unknown as ComponentType<UiProps>;

function MultiSheetBody({
  surfaces,
  status,
}: {
  surfaces: { id: string; title: string }[];
  status: SheetStatus;
}): ReactElement {
  const failed = useSyncExternalStore(status.subscribe, status.getSnapshot);
  return h(
    StackBox,
    { gap: "xs" },
    h(TextBox, { size: "sm" }, "These drafts have unsaved changes:"),
    h(
      StackBox,
      { gap: 2 },
      ...surfaces.map((surface) =>
        h(
          TextBox,
          { key: surface.id, size: "sm", fw: 500, "data-ui-dialog-surface": surface.id },
          surface.title,
        ),
      ),
    ),
    h(
      TextBox,
      { size: "xs", c: "dimmed" },
      "Save all writes them in order and stops at the first failure.",
    ),
    failed
      ? h(
          TextBox,
          { c: "red", size: "xs", "data-ui-dialog-multi-failed": true },
          `Saving stopped at "${failed}". That draft is still open.`,
        )
      : null,
  );
}

/**
 * The multi-surface sheet: one list of dirty surfaces, Save all sequential and
 * stopping at the first failure, Discard all, Stay. Never a chain of dialogs.
 */
function openMultiSheet(context: MultiLeaveContext): Promise<LeaveDecision> {
  if (isLeaving()) return Promise.resolve<LeaveDecision>("leave");
  return withGuardLock(
    () =>
      new Promise<LeaveDecision>((resolve) => {
        const status = createSheetStatus();
        let settled = false;
        const settle = (decision: LeaveDecision): void => {
          if (settled) return;
          settled = true;
          resolve(decision);
        };
        discardGuard({
          body: h(MultiSheetBody, { surfaces: context.surfaces, status }),
          saveError: SAVE_ALL_FAILED,
          saveLabel: "Save all",
          discardLabel: "Discard all",
          stayLabel: "Stay",
          onSave: async () => {
            let saved = false;
            try {
              saved = await context.save();
            } catch {
              saved = false;
            }
            if (saved) {
              settle("leave");
              return true;
            }
            // Save all stops at the first failure, so the first surface still
            // dirty in save order is the one that failed.
            const failed = context.surfaces.find((surface) => isTabDirty(surface.id));
            status.fail(failed?.title ?? "the draft");
            return false;
          },
          onDiscard: () => settle("leave"),
          onStay: () => settle("stay"),
        });
      }),
  );
}

/**
 * Paths 3, 4, and 5 (settings nav, browser Back / Forward, app route). The
 * router's blocker is the only navigation seam, and it answers with the same
 * multi-surface decision a switch UI does: one sheet for N dirty surfaces.
 *
 * With no router in the document (`registerNavigationBlocker` installs nothing
 * there) this is a no-op that lets the navigation through -- node tests and a
 * host that never mounts a router keep working, and no URL is ever trapped.
 * The router is created inside `bootstrapHost`'s mount step, so the install site
 * must run after `mountRouter` for the blocker to attach.
 */
function installRouterBlocker(): () => void {
  return registerNavigationBlocker(() => assertCanLeaveAll());
}

/**
 * Installs the dialog-backed single and multi guards on the P2 registries plus
 * the router navigation blocker. Returns a disposer that restores whatever was
 * installed before and detaches the blocker.
 */
export function installEditorLeaveGuard(): () => void {
  const restoreSingle = setLeaveGuard((context) => openSingleSheet(context));
  const restoreMulti = setMultiLeaveGuard((context) => openMultiSheet(context));
  const releaseNavigation = installRouterBlocker();
  return () => {
    releaseNavigation();
    restoreMulti();
    restoreSingle();
  };
}

async function performWhileLeaving(perform: () => void | Promise<void>): Promise<boolean> {
  const previous = leaving;
  leaving = true;
  try {
    await perform();
    return true;
  } finally {
    leaving = previous;
  }
}

/**
 * Paths 1 and 2 (Header Close, Esc): clean performs immediately, dirty asks the
 * sheet, Stay resolves false, and a save failure resolves to Stay. The close
 * itself runs with `leaving` set, so a surface unregistering during its own
 * unmount cannot reopen the sheet.
 */
export async function requestLeave(
  surfaceId: string,
  perform: () => void | Promise<void>,
): Promise<boolean> {
  if (leaving) return performWhileLeaving(perform);
  if (!isTabDirty(surfaceId)) return performWhileLeaving(perform);
  const allowed = await assertCanLeave(surfaceId);
  if (!allowed) return false;
  return performWhileLeaving(perform);
}

/**
 * Paths 11 and 13 (switch UI, logout): every dirty surface in one sheet, since
 * the navigation drops them all. Zero dirty performs immediately.
 */
export async function requestLeaveAll(perform: () => void | Promise<void>): Promise<boolean> {
  if (leaving) return performWhileLeaving(perform);
  if (!(await assertCanLeaveAll())) return false;
  return performWhileLeaving(perform);
}

/**
 * Paths 3, 4, and 5 (settings nav, browser Back / Forward, app route). The
 * host router is not built yet; this is the seam its blocker calls, and it
 * answers with the same decision family a close does.
 */
export function requestNavigation(perform: () => void | Promise<void>): Promise<boolean> {
  return requestLeaveAll(perform);
}

/**
 * Path 14 (collection selection change). The surface does not unmount, so this
 * is not `assertCanLeave`: it resolves "switch" (save/discard then select) or
 * "stay", and Stay keeps the old selection.
 */
export async function requestSwitch(
  surfaceId: string,
  nextKey: string,
  select: (key: string) => void,
): Promise<"switch" | "stay"> {
  if (leaving || !isTabDirty(surfaceId)) {
    select(nextKey);
    return "switch";
  }
  if (!(await assertCanLeave(surfaceId))) return "stay";
  select(nextKey);
  return "switch";
}

/**
 * Path 9: the child popout runs this before it posts `POPOUT_CLOSED`. The
 * transport is P1's; this module only answers closed vs blocked.
 */
export async function handlePopoutUserClose(surfaceId: string): Promise<"closed" | "blocked"> {
  return (await requestLeave(surfaceId, NOOP)) ? "closed" : "blocked";
}

/**
 * Path 10: the master asked the popout to close (`POPOUT_CLOSE_REQUEST`); the
 * child either closes or answers `POPOUT_CLOSE_BLOCKED`. Same decision, one
 * entry point per path.
 */
export async function handlePopoutCloseRequest(surfaceId: string): Promise<"closed" | "blocked"> {
  return (await requestLeave(surfaceId, NOOP)) ? "closed" : "blocked";
}
