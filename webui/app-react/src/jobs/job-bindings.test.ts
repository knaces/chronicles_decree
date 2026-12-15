// Job bindings (ui-composer-jobs.md C-15, P2-14): `Ctrl/Cmd+J` only, no
// `KeyScope` of its own, editable scopes allowed, default browser action denied.

import { describe, expect, it, vi } from "vitest";
import { chordsMatch } from "../shell/key-scope";
import { jobBindings } from "./job-bindings";

function chordEvent(key: string, modifiers: Partial<Record<"ctrlKey" | "metaKey", boolean>> = {}) {
  return {
    key,
    ctrlKey: modifiers.ctrlKey === true,
    metaKey: modifiers.metaKey === true,
    shiftKey: false,
    altKey: false,
  };
}

describe("jobBindings", () => {
  it("registers one Ctrl/Cmd+J toggle that works in editable scopes", () => {
    const bindings = jobBindings(() => {});
    expect(bindings).toHaveLength(1);
    const [binding] = bindings;
    expect(binding?.id).toBe("jobs.toggleDock");
    expect(binding?.label).toBe("Toggle job dock");
    expect(binding?.group).toBe("Jobs");
    expect(binding?.allowInEditable).toBe(true);
    expect(binding?.chord).toEqual({ key: "j", ctrl: true });
    expect(chordsMatch(chordEvent("j", { ctrlKey: true }), binding!.chord)).toBe(true);
    expect(chordsMatch(chordEvent("j", { metaKey: true }), binding!.chord)).toBe(true);
    expect(chordsMatch(chordEvent("j"), binding!.chord)).toBe(false);
    expect(chordsMatch(chordEvent("j", { ctrlKey: true }), { key: "j", ctrl: true, shift: true })).toBe(
      false,
    );
  });

  it("runs the toggle and denies the browser default", () => {
    const onToggleDock = vi.fn();
    const preventDefault = vi.fn();
    const [binding] = jobBindings(onToggleDock);
    binding!.run({ preventDefault } as unknown as KeyboardEvent);
    expect(onToggleDock).toHaveBeenCalledTimes(1);
    expect(preventDefault).toHaveBeenCalledTimes(1);
  });
});
