// @vitest-environment happy-dom
// The placeholder body (ui-remaining-surfaces.md 13, Phase 1): a surface that has
// not landed yet renders the two hooks section 5.3 fixes -- `data-ui-surface` on the
// root and `data-ui-state="loading"` -- labelled with its table title, and declares
// no frame size of its own.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { AppProviders } from "../../design/mantine-provider";
import PlaceholderSurfaceBody from "./placeholder";
import "../index";
import type { SurfaceKind } from "../types";

interface Mounted {
  container: HTMLDivElement;
  unmount(): void;
}

function mount(kind: SurfaceKind): Mounted {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      <AppProviders>
        <PlaceholderSurfaceBody windowKey={`${kind}@chat:1`} kind={kind} />
      </AppProviders>,
    );
  });
  return {
    container,
    unmount() {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

describe("PlaceholderSurfaceBody", () => {
  it("carries the surface id, the loading state, and the table title", () => {
    const view = mount("lorebook");
    const root = view.container.querySelector('[data-ui-surface="lorebook"]');
    expect(root).not.toBeNull();
    expect(root?.getAttribute("data-ui-state")).toBe("loading");
    expect(view.container.querySelector('[aria-label="Loading Lorebook"]')).not.toBeNull();
    view.unmount();
  });
});
