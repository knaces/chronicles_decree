// @vitest-environment happy-dom
// Guided-origin marks (ui-collections-guided.md 5.4/6.1): a union per surface,
// cleared by an explicit call (a host Save/Discard), and reactive through
// `useGuidedMark`.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { ReactElement } from "react";
import { clearGuided, guidedMarks, markGuided, useGuidedMark } from "./origin";

const SURFACE = "library:universes#universe:Mira";

afterEach(() => {
  clearGuided(SURFACE);
});

describe("guided origin marks", () => {
  it("starts empty", () => {
    expect(guidedMarks(SURFACE).size).toBe(0);
  });

  it("unions repeated inserts and ignores an empty list", () => {
    markGuided(SURFACE, ["name", "scenario"]);
    markGuided(SURFACE, []);
    markGuided(SURFACE, ["scenario", "greetings.0"]);
    expect([...guidedMarks(SURFACE)].sort()).toEqual(["greetings.0", "name", "scenario"]);
  });

  it("clears only the named surface", () => {
    const other = "library:characters#character:7";
    markGuided(SURFACE, ["name"]);
    markGuided(other, ["name"]);
    try {
      clearGuided(SURFACE);
      expect(guidedMarks(SURFACE).size).toBe(0);
      expect([...guidedMarks(other)]).toEqual(["name"]);
    } finally {
      clearGuided(other);
    }
  });

  it("tracks one path reactively", async () => {
    const seen: boolean[] = [];

    function Probe(): ReactElement {
      const marked = useGuidedMark(SURFACE, "name");
      seen.push(marked);
      return <span data-ui-probe={marked ? "true" : "false"} />;
    }

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(<Probe />);
    });
    expect(seen.at(-1)).toBe(false);

    await act(async () => {
      markGuided(SURFACE, ["name"]);
    });
    expect(seen.at(-1)).toBe(true);
    expect(container.querySelector('[data-ui-probe="true"]')).not.toBeNull();

    await act(async () => {
      clearGuided(SURFACE);
    });
    expect(seen.at(-1)).toBe(false);

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });
});
