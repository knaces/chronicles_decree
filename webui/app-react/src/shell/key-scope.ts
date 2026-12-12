// The single hotkey owner (ui-foundation.md 13.3). One document `keydown`
// listener delegates to one registry; every shell shortcut registers here so
// Spotlight (Ctrl+K), rails (Ctrl+B / Ctrl+Shift+B), and tab close (Alt+W)
// never fork a second global listener.

import { useEffect, useRef } from "react";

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
      for (const binding of list) {
        if (!chordsMatch(event, binding.chord)) continue;
        if (editable && !binding.allowInEditable) continue;
        if (binding.when && !binding.when()) continue;
        binding.run(event);
        return true;
      }
      return false;
    },
  };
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
      run: () => actions.toggleSpotlight(),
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
