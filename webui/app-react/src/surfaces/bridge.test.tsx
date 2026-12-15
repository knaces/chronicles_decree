// @vitest-environment happy-dom
// The surface -> tab bridge (ui-remaining-surfaces.md 13 P5.1b). One registration
// per instance key serves the rail, a window, and a popout; the body is loaded by
// the def's `load` inside `render()`, so the first paint is the state kit's
// skeleton and a rejected import is an `ErrorBlock` whose Retry re-imports.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { ReactElement } from "react";
import { AppProviders } from "../design/mantine-provider";
import { Rail } from "../shell/rail";
import { surfaceHarness } from "../test/surfaces";
import type { SurfaceHarness } from "../test/surfaces";
import { waitUntil } from "../test/wait-for";
import { adoptSurfaceTabs, openSurface } from "./open";
import { registerSurface } from "./registry";
import "./index";
import type { SurfaceProps, SurfaceKind } from "./types";

function BridgeBody({ windowKey, kind }: SurfaceProps): ReactElement {
  return (
    <div data-testid="bridge-body" data-ui-surface={kind}>
      {windowKey}
    </div>
  );
}

function RetriedBody(): ReactElement {
  return <div data-testid="retried-body" />;
}

const OK_KIND = "test-bridge" as SurfaceKind;
const FAIL_KIND = "test-bridge-fail" as SurfaceKind;

/** The failing kind throws on its first import and succeeds on the retry. */
let failNext = true;

registerSurface({
  kind: OK_KIND,
  title: (key) => `Bridge ${key}`,
  hosts: ["rail-left", "window", "popout"],
  defaultHost: "rail-left",
  route: true,
  popout: true,
  instance: "chat",
  defaultSize: { width: 400, height: 300 },
  minSize: { width: 320, height: 240 },
  transfers: ["left", "popout"],
  load: async () => ({ default: BridgeBody }),
});

registerSurface({
  kind: FAIL_KIND,
  title: "Bridge failure",
  hosts: ["rail-left"],
  defaultHost: "rail-left",
  route: true,
  popout: false,
  instance: "chat",
  defaultSize: { width: 400, height: 300 },
  minSize: { width: 320, height: 240 },
  transfers: ["left"],
  load: async () => {
    if (failNext) {
      failNext = false;
      throw new Error("the chunk never arrived");
    }
    return { default: RetriedBody };
  },
});

let harness: SurfaceHarness | null = null;

afterEach(() => {
  harness?.dispose();
  harness = null;
});

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

function mount(element: ReactElement): Mounted {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(<AppProviders>{element}</AppProviders>);
  });
  return {
    container,
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function defFor(key: string) {
  const def = harness?.tabs.def(key);
  if (def === undefined) throw new Error(`no tab def registered for "${key}"`);
  return def;
}

describe("surface -> tab bridge", () => {
  it("serves one registration in the rail, a window, and a popout", async () => {
    harness = surfaceHarness();
    const instance = { kind: OK_KIND, chatId: 12 };
    const key = `${OK_KIND}@chat:12`;

    expect(await openSurface(instance)).toBe("opened");
    expect(harness.tabs.snapshot().hosts[key]).toBe("left");

    const def = defFor(key);
    // The function title is projected with this instance's key.
    expect(def.title).toBe(`Bridge ${key}`);
    expect(def.kind).toBe(OK_KIND);
    expect(def.defaultHost).toBe("left");
    expect(def.defaultSize).toEqual({ width: 400, height: 300 });

    const view = mount(<>{def.render()}</>);
    // The lazy module has not resolved yet: the first paint is the state kit.
    expect(view.container.querySelector('[data-ui-state="loading"]')).not.toBeNull();
    await waitUntil(() => view.container.querySelector('[data-testid="bridge-body"]') !== null);
    expect(view.container.textContent).toContain(key);
    await view.unmount();

    // Window host: the same def object and one tab record, never a clone.
    expect(await openSurface(instance, "window")).toBe("moved");
    expect(harness.tabs.def(key)).toBe(def);
    expect(Object.keys(harness.tabs.snapshot().hosts)).toEqual([key]);

    // Popout: still the same registration, and the P1 target carries the chat.
    expect(await openSurface(instance, "popout")).toBe("opened");
    expect(harness.tabs.def(key)).toBe(def);
    expect(harness.popoutTargets).toEqual([{ kind: OK_KIND, chatId: 12 }]);
  });

  it("renders a seeded rail tab in the left rail through the same def", async () => {
    harness = surfaceHarness();
    const key = `${OK_KIND}@chat:4`;
    // The reload/seed path: the key is already in `tabs/rails`, so the bridge
    // registers it without any `openSurface` call.
    adoptSurfaceTabs(harness.tabs, [key]);
    harness.tabs.open(key, "left");
    const snapshot = harness.tabs.snapshot();
    expect(snapshot.rails.left.order).toEqual([key]);

    const view = mount(
      <Rail
        side="left"
        width={320}
        collapsed={false}
        snapshot={snapshot}
        registry={harness.tabs}
        onToggleCollapse={() => {}}
        onActivate={(id) => harness?.tabs.activate(id)}
        onClose={() => {}}
        onOpenTab={() => {}}
      />,
    );

    expect(view.container.querySelector(`[data-rail-tab="${key}"]`)?.textContent).toContain(
      `Bridge ${key}`,
    );
    await waitUntil(() => view.container.querySelector('[data-testid="bridge-body"]') !== null);
    expect(view.container.querySelector('[data-testid="bridge-body"]')?.textContent).toBe(key);

    await view.unmount();
  });

  it("renders ErrorBlock and Retry re-imports the body", async () => {
    failNext = true;
    harness = surfaceHarness();
    const key = `${FAIL_KIND}@chat:3`;
    expect(await openSurface({ kind: FAIL_KIND, chatId: 3 })).toBe("opened");

    const view = mount(<>{defFor(key).render()}</>);
    await waitUntil(() => view.container.querySelector('[data-ui-state="error"]') !== null);
    expect(view.container.textContent).toContain("Bridge failure unavailable");
    expect(view.container.textContent).toContain("the chunk never arrived");

    const retry = [...view.container.querySelectorAll("button")].find(
      (button) => button.textContent === "Retry",
    );
    expect(retry).toBeDefined();
    await act(async () => {
      retry?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await waitUntil(() => view.container.querySelector('[data-testid="retried-body"]') !== null);
    expect(view.container.querySelector('[data-ui-state="error"]')).toBeNull();

    await view.unmount();
  });
});
