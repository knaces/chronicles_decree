// @vitest-environment happy-dom
// Per-stage text store (ui-chat-stream.md 2.2, 9 A2.1): one revision per stage,
// no cross-stage notification, alias resolution, and a hook that re-renders
// only the stage it subscribes to.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { createStageTextStore, useStageText } from "./stage-text";
import type { StageTextStore } from "./stage-text";

let renders = 0;

function Probe({ store, stageKey }: { store: StageTextStore; stageKey: string }): ReactElement {
  renders += 1;
  const text = useStageText(store, stageKey);
  return <span data-probe>{text}</span>;
}

interface Mounted {
  container: HTMLDivElement;
  render(next: ReactElement): Promise<void>;
  unmount(): Promise<void>;
}

async function mount(element: ReactElement): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(element);
  });
  return {
    container,
    async render(next) {
      await act(async () => {
        root.render(next);
      });
    },
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

describe("createStageTextStore", () => {
  it("notifies only the stage that changed", () => {
    const store = createStageTextStore({ main: "", "party:1": "" });
    const primary = vi.fn();
    const party = vi.fn();
    store.subscribe("main", primary);
    store.subscribe("party", party);

    store.append("main", "hello");

    expect(primary).toHaveBeenCalledTimes(1);
    expect(party).not.toHaveBeenCalled();
    expect(store.get("party:1")).toBe("");
    expect(store.revision("party:1")).toBe(0);
  });

  it("bumps the revision of the addressed stage only", () => {
    const store = createStageTextStore({ main: "", "party:1": "" });
    expect(store.revision("main")).toBe(0);

    store.set("main", "a");
    expect(store.revision("main")).toBe(1);
    store.append("main", "b");
    expect(store.revision("main")).toBe(2);
    expect(store.get("main")).toBe("ab");

    store.set("main", "ab");
    expect(store.revision("main")).toBe(2);

    expect(store.revision("party:1")).toBe(0);
    expect(store.revision("universe:1")).toBe(0);
  });

  it("resolves aliases to the first canonical stage key in the store", () => {
    const store = createStageTextStore({ main: "", "party:1": "", "universe:2": "" });

    store.set("primary", "p");
    expect(store.get("main")).toBe("p");
    store.set("party", "q");
    expect(store.get("party:1")).toBe("q");
    store.set("followup", "r");
    expect(store.get("universe:2")).toBe("r");

    // A canonical key is never rewritten by an alias read.
    expect(store.get("primary")).toBe("p");
    expect(store.get("party")).toBe("q");
    expect(store.get("followup")).toBe("r");
  });

  it("moves an alias subscriber onto a canonical key that appears later", () => {
    const store = createStageTextStore();
    const listener = vi.fn();
    store.subscribe("party", listener);

    store.append("party", "pre");
    expect(listener).toHaveBeenCalledTimes(1);

    store.append("party:4", "canon");
    expect(listener).toHaveBeenCalledTimes(2);
    expect(store.get("party")).toBe("canon");

    store.append("party:4", "!");
    expect(listener).toHaveBeenCalledTimes(3);
    expect(store.get("party:4")).toBe("canon!");
  });

  it("keeps an alias as the key when no canonical key exists yet", () => {
    const store = createStageTextStore();
    store.append("party", "z");
    expect(store.get("party")).toBe("z");
    expect(store.get("party:3")).toBe("");
    expect(store.revision("party")).toBe(1);
  });

  it("fires structure listeners only when a new stage key appears", () => {
    const store = createStageTextStore();
    const structure = vi.fn();
    store.subscribeStructure?.(structure);

    store.append("main", "a");
    expect(structure).toHaveBeenCalledTimes(1);
    store.append("main", "b");
    expect(structure).toHaveBeenCalledTimes(1);
    store.set("main", "b");
    expect(structure).toHaveBeenCalledTimes(1);
  });
});

describe("useStageText", () => {
  it("re-renders only for the subscribed stage", async () => {
    const store = createStageTextStore({ main: "", "party:1": "" });
    renders = 0;
    const view = await mount(<Probe store={store} stageKey="main" />);
    try {
      expect(view.container.textContent).toBe("");
      const baseline = renders;

      await act(async () => {
        store.append("party:1", "other");
      });
      expect(renders).toBe(baseline);
      expect(view.container.textContent).toBe("");

      await act(async () => {
        store.append("main", "mine");
      });
      expect(renders).toBeGreaterThan(baseline);
      expect(view.container.textContent).toBe("mine");
    } finally {
      await view.unmount();
    }
  });

  it("follows an alias to a canonical key that appears later", async () => {
    const store = createStageTextStore();
    const view = await mount(<Probe store={store} stageKey="party" />);
    try {
      await act(async () => {
        store.append("party:7", "seven");
      });
      expect(view.container.textContent).toBe("seven");

      await act(async () => {
        store.append("party:7", " more");
      });
      expect(view.container.textContent).toBe("seven more");
    } finally {
      await view.unmount();
    }
  });
});
