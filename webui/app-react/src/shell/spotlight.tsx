// One spotlight registry and the shell component (ui-foundation.md F-15, 13.3).
//
// P2 registers no product actions here: P3/P4/P5 append groups through
// `registerSpotlightActions`, and the help sheet reads the same registry plus
// the key-scope registry. `Ctrl/Cmd+K` stays owned by `KeyScope`; Spotlight
// itself runs with `shortcut={null}` so there is exactly one hotkey owner.
//
// `design/mantine-provider.tsx` mounts this shell; it imports nothing from
// `design/`, so the provider-to-shell edge stays acyclic.

import { useEffect, useRef, useSyncExternalStore } from "react";
import type { ReactElement, ReactNode } from "react";
import { Spotlight } from "@mantine/spotlight";
import type { SpotlightActionData, SpotlightActionGroupData } from "@mantine/spotlight";
import { spotlight } from "@mantine/spotlight";
import { overlayStack } from "./overlay-stack";

export interface SpotlightAction {
  id: string;
  label: string;
  description?: string;
  keywords?: string[];
  icon?: ReactNode;
  group: string;
  run(): void | Promise<void>;
}

const SPOTLIGHT_TAGS = ["input", "textarea", "select", "[contenteditable]"];

const entries = new Map<string, SpotlightAction>();
const listeners = new Set<() => void>();
let version = 0;
let cachedGroups: SpotlightActionGroupData[] = [];
let cachedVersion = -1;

function emit(): void {
  version += 1;
  for (const listener of [...listeners]) listener();
}

function buildGroups(): SpotlightActionGroupData[] {
  const groups = new Map<string, SpotlightActionData[]>();
  for (const action of entries.values()) {
    const bucket = groups.get(action.group) ?? [];
    bucket.push({
      id: action.id,
      label: action.label,
      description: action.description,
      keywords: action.keywords,
      leftSection: action.icon,
      onClick: () => {
        void action.run();
      },
    });
    groups.set(action.group, bucket);
  }
  return Array.from(groups, ([group, actions]) => ({ group, actions })).filter(
    (group) => group.actions.length > 0,
  );
}

/** Registers a group; duplicate ids replace the earlier action in place. */
export function registerSpotlightActions(
  group: string,
  actions: SpotlightAction[],
): () => void {
  const owned = actions.map((action) => ({ ...action, group }));
  for (const action of owned) entries.set(action.id, action);
  emit();

  return () => {
    let changed = false;
    for (const action of owned) {
      if (entries.get(action.id) === action) {
        entries.delete(action.id);
        changed = true;
      }
    }
    if (changed) emit();
  };
}

/**
 * Grouped snapshot in insertion order; also the `useSyncExternalStore`
 * snapshot, so an unchanged registry returns the same array reference.
 */
export function resolveSpotlightActions(): SpotlightActionGroupData[] {
  if (cachedVersion !== version) {
    cachedGroups = buildGroups();
    cachedVersion = version;
  }
  return cachedGroups;
}

export function clearSpotlightActions(): void {
  entries.clear();
  emit();
}

export function subscribeSpotlight(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export interface SpotlightShellProps {
  /** Always null by default: `KeyScope` owns the shortcut. */
  shortcut?: string | null;
  nothingFound?: ReactNode;
}

export function SpotlightShell({
  shortcut = null,
  nothingFound,
}: SpotlightShellProps): ReactElement {
  const actions = useSyncExternalStore(subscribeSpotlight, resolveSpotlightActions);
  const entryId = useRef<string | null>(null);

  // One Esc entry while the overlay is open, so Escape closes the spotlight
  // before the window or dialog behind it, and the entry leaves with it. The
  // spotlight store singleton is not exported by the package barrel, so the
  // open/close transitions come from the component's own public callbacks;
  // the shortcut stays `null` (KeyScope is still the only hotkey owner).
  const pushEntry = (): void => {
    if (entryId.current !== null) return;
    entryId.current = overlayStack.push({ kind: "spotlight", onEsc: () => spotlight.close() });
  };

  const removeEntry = (): void => {
    if (entryId.current === null) return;
    overlayStack.remove(entryId.current);
    entryId.current = null;
  };

  // A shell unmounted while the overlay is open must not leak its layer.
  useEffect(() => removeEntry, []);

  return (
    <Spotlight
      shortcut={shortcut}
      tagsToIgnore={SPOTLIGHT_TAGS}
      triggerOnContentEditable={false}
      actions={actions}
      nothingFound={nothingFound}
      onSpotlightOpen={pushEntry}
      onSpotlightClose={removeEntry}
    />
  );
}
