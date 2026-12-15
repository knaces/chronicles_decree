// The single hotkey owner (ui-foundation.md 13.3). One document `keydown`
// listener delegates to one registry; every shell shortcut registers here so
// Spotlight (Ctrl+K), rails (Ctrl+B / Ctrl+Shift+B), and tab close (Alt+W)
// never fork a second global listener.
//
// Bindings carry a scope (ui-foundation.md 13.3, D-14): a mounted `overlay`
// outranks a mounted `surface`, which outranks the always-on `global` rank. A
// scope with no matching chord never blocks the rank below, so a focused chat
// keeps its Alt+Arrow keys without stealing Ctrl+K, and an open sheet keeps
// Escape without swallowing the shell's own chords. Editable targets suppress
// every binding that does not opt into `allowInEditable` (the spec 4.8
// allowlist: Ctrl/Cmd+Enter, Ctrl/Cmd+S, Ctrl/Cmd+K).

import { useEffect, useRef } from "react";

export type KeyScopeName = "global" | "surface" | "overlay";

export interface KeyChord {
  key: string;
  ctrl?: boolean;
  meta?: boolean;
  shift?: boolean;
  alt?: boolean;
}

export interface KeyBinding {
  id: string;
  label: string;
  group: string;
  /** Absent means `"global"`: the shell's always-on rank. */
  scope?: KeyScopeName;
  chord: KeyChord;
  allowInEditable?: boolean;
  when?: () => boolean;
  run(event: KeyboardEvent): void;
}

type ChordEvent = {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
};

/**
 * `ctrl: true` matches Ctrl or Cmd (one binding per action); an absent ctrl
 * flag requires neither. `shift`/`alt`/`meta` are exact: an absent modifier must
 * be up, so Ctrl+Shift+B never also fires Ctrl+B.
 */
export function chordsMatch(event: ChordEvent, chord: KeyChord): boolean {
  const wantsMeta = chord.meta === true;
  const ctrlOk =
    chord.ctrl === true
      ? event.ctrlKey || event.metaKey
      : wantsMeta
        ? !event.ctrlKey
        : !event.ctrlKey && !event.metaKey;
  const metaOk = wantsMeta ? event.metaKey : chord.ctrl === true ? true : !event.metaKey;
  const shiftOk = chord.shift === true ? event.shiftKey : !event.shiftKey;
  const altOk = chord.alt === true ? event.altKey : !event.altKey;
  const keyOk = event.key.toLowerCase() === chord.key.toLowerCase();
  return ctrlOk && metaOk && shiftOk && altOk && keyOk;
}

/**
 * The label the help sheet prints: `Ctrl/Cmd+Alt+Shift+Key`, in that order.
 * A single character key is upper-cased (`B`, `?`); a named key keeps its own
 * spelling (`ArrowUp`, `End`, `Escape`).
 */
export function chordLabel(chord: KeyChord): string {
  const parts: string[] = [];
  if (chord.ctrl === true) parts.push("Ctrl/Cmd");
  else if (chord.meta === true) parts.push("Cmd");
  if (chord.alt === true) parts.push("Alt");
  if (chord.shift === true) parts.push("Shift");
  parts.push(chord.key.length === 1 ? chord.key.toUpperCase() : chord.key);
  return parts.join("+");
}

/** Editable targets suppress every binding that does not opt in. */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target) return false;
  const element = target as Partial<HTMLElement> & { tagName?: unknown };
  if (typeof element.tagName !== "string") return false;
  if (element.tagName === "INPUT" || element.tagName === "TEXTAREA" || element.tagName === "SELECT") {
    return true;
  }
  if (element.isContentEditable === true) return true;
  return typeof element.closest === "function" && element.closest('[contenteditable="true"]') !== null;
}

/** Highest rank first: an overlay owns the chord before a surface and a surface before the shell. */
const SCOPE_ORDER: readonly KeyScopeName[] = ["overlay", "surface", "global"];

/**
 * Open scopes, counted rather than flagged: StrictMode mounts twice and
 * disposes twice, so the multiset nets out and a scope never leaks a binding
 * into the next surface.
 */
const openScopes = new Map<KeyScopeName, number>();

/**
 * Marks `scope` as mounted until the returned disposer runs. Disposal is
 * symmetric and idempotent: mounting twice needs two disposals, and calling one
 * disposer twice never closes a scope another mount still holds.
 */
export function mountScope(scope: KeyScopeName): () => void {
  openScopes.set(scope, (openScopes.get(scope) ?? 0) + 1);
  let mounted = true;
  return () => {
    if (!mounted) return;
    mounted = false;
    const count = (openScopes.get(scope) ?? 0) - 1;
    if (count > 0) openScopes.set(scope, count);
    else openScopes.delete(scope);
  };
}

/** Mounts `scope` for the calling component's lifetime (StrictMode-safe). */
export function useShortcutScope(scope: KeyScopeName): void {
  useEffect(() => mountScope(scope), [scope]);
}

/** `global` needs no mount: it is the shell's own rank. */
function scopeIsOpen(scope: KeyScopeName): boolean {
  return scope === "global" || (openScopes.get(scope) ?? 0) > 0;
}

function bindingScope(binding: KeyBinding): KeyScopeName {
  return binding.scope ?? "global";
}

export function createKeyRegistry(bindings: KeyBinding[] = []): {
  register(binding: KeyBinding): () => void;
  bindings(): KeyBinding[];
  handle(event: KeyboardEvent): boolean;
} {
  const list = [...bindings];

  return {
    register(binding: KeyBinding): () => void {
      list.push(binding);
      return () => {
        const index = list.indexOf(binding);
        if (index >= 0) list.splice(index, 1);
      };
    },
    bindings(): KeyBinding[] {
      return [...list];
    },
    handle(event: KeyboardEvent): boolean {
      if (event.defaultPrevented || event.isComposing) return false;
      const editable = isEditableTarget(event.target);
      for (const scope of SCOPE_ORDER) {
        if (!scopeIsOpen(scope)) continue;
        for (const binding of list) {
          if (bindingScope(binding) !== scope) continue;
          if (!chordsMatch(event, binding.chord)) continue;
          if (editable && !binding.allowInEditable) continue;
          if (binding.when && !binding.when()) continue;
          binding.run(event);
          return true;
        }
      }
      return false;
    },
  };
}

/**
 * The one document key registry (ui-editor-shell.md 12.1 A-14). `AppShell`
 * mounts the single `KeyScope` over it; an editor surface registers its
 * `Ctrl/Cmd+S` here instead of mounting a second scope, so a document never
 * forks the `keydown` listener.
 */
export const shellKeyRegistry = createKeyRegistry();

/**
 * Registers bindings into `shellKeyRegistry` and returns one disposer. Called
 * from an effect so StrictMode re-registration is counted, not duplicated.
 */
export function registerBindings(bindings: KeyBinding[]): () => void {
  const disposers = bindings.map((binding) => shellKeyRegistry.register(binding));
  return () => {
    for (const dispose of disposers) dispose();
  };
}

/** One row of the generated shortcut sheet (ui-foundation.md 13.3, D-14). */
export interface HelpEntry {
  id: string;
  label: string;
  group: string;
  scope: KeyScopeName;
  chord: KeyChord;
  allowInEditable: boolean;
}

/**
 * The shortcut sheet's data: every registered binding in registration order,
 * deduped by `id` with the latest registration winning the row. The sheet never
 * keeps a hand-written list, so a new binding appears without editing it.
 */
export function helpEntries(): HelpEntry[] {
  const byId = new Map<string, HelpEntry>();
  for (const binding of shellKeyRegistry.bindings()) {
    byId.set(binding.id, {
      id: binding.id,
      label: binding.label,
      group: binding.group,
      scope: bindingScope(binding),
      chord: binding.chord,
      allowInEditable: binding.allowInEditable === true,
    });
  }
  return [...byId.values()];
}

/** Mounts the one document listener and delegates to the latest registry. */
export function KeyScope({
  registry,
  target,
}: {
  registry: ReturnType<typeof createKeyRegistry>;
  target?: Document;
}): null {
  const latest = useRef(registry);

  useEffect(() => {
    latest.current = registry;
  });

  useEffect(() => {
    const owner = target ?? (typeof document === "undefined" ? undefined : document);
    if (!owner) return undefined;
    const listener = (event: KeyboardEvent) => {
      latest.current.handle(event);
    };
    owner.addEventListener("keydown", listener);
    return () => owner.removeEventListener("keydown", listener);
  }, [target]);

  return null;
}

export function shellBindings(actions: {
  toggleRail(side: "left" | "right"): void;
  toggleSpotlight(): void;
  closeActiveTab(): void;
  openShortcutHelp(): void;
}): KeyBinding[] {
  return [
    {
      id: "shell.toggleLeftRail",
      label: "Toggle left rail",
      group: "Layout",
      chord: { key: "b", ctrl: true },
      run: () => actions.toggleRail("left"),
    },
    {
      id: "shell.toggleRightRail",
      label: "Toggle right rail",
      group: "Layout",
      chord: { key: "b", ctrl: true, shift: true },
      run: () => actions.toggleRail("right"),
    },
    {
      id: "shell.spotlight",
      label: "Open spotlight",
      group: "Navigation",
      chord: { key: "k", ctrl: true },
      // Spotlight is on the spec 4.8 allowlist: Ctrl/Cmd+K works from a draft.
      allowInEditable: true,
      run: () => actions.toggleSpotlight(),
    },
    {
      id: "shell.shortcutHelp",
      label: "Keyboard shortcuts",
      group: "Navigation",
      // Shift+/ is the key that prints `?`; an editable target keeps the
      // character, so the sheet never opens over a draft.
      chord: { key: "?", shift: true },
      allowInEditable: false,
      run: () => actions.openShortcutHelp(),
    },
    {
      id: "shell.closeActiveTab",
      label: "Close active tab",
      group: "Tabs",
      chord: { key: "w", alt: true },
      run: () => actions.closeActiveTab(),
    },
  ];
}
