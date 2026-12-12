// @vitest-environment happy-dom
// LiveTailBorder: stage ratio math, mount/unmount by state, reduced motion, and
// the import guard (only the live-tail module may reference this file).

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { ReactElement } from "react";
import { AppProviders } from "../design/mantine-provider";
import { LiveTailBorder, liveTailProgress } from "./live-tail-border";

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function mount(element: ReactElement): { container: HTMLDivElement; unmount(): Promise<void> } {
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

afterEach(() => {
  document.body.innerHTML = "";
});

describe("liveTailProgress", () => {
  it("is 0 without stages and caps streaming at 0.99", () => {
    expect(liveTailProgress(undefined)).toBe(0);
    expect(liveTailProgress({ steps: 0, done: 0 })).toBe(0);
    expect(liveTailProgress({ steps: 3, done: 1 })).toBeCloseTo(1 / 3);
    expect(liveTailProgress({ steps: 4, done: 4 })).toBe(0.99);
    expect(liveTailProgress({ steps: 4, done: 10 })).toBe(0.99);
    expect(liveTailProgress({ steps: 4, done: -2 })).toBe(0);
  });
});

describe("LiveTailBorder", () => {
  it("mounts a beam ring while pending", async () => {
    const view = mount(
      <LiveTailBorder state="pending">
        <span>tail</span>
      </LiveTailBorder>,
    );
    await flush();

    expect(view.container.textContent).toContain("tail");
    expect(view.container.querySelector('[data-variant="beam"], [data-beam-mode="dot"]')).not.toBeNull();
    expect(view.container.querySelector('[data-animate="true"]')).not.toBeNull();
    expect(view.container.querySelector('[data-reduced-motion="respect"]')).not.toBeNull();

    await view.unmount();
  });

  it("mounts a draw ring while streaming", async () => {
    const view = mount(
      <LiveTailBorder state="streaming" progress={{ steps: 4, done: 1 }}>
        <span>tail</span>
      </LiveTailBorder>,
    );
    await flush();

    const svg = view.container.querySelector('svg[data-variant="draw"]');
    expect(svg).not.toBeNull();
    expect(svg?.getAttribute("data-animate")).toBe("true");

    await view.unmount();
  });

  it("renders failed and final states unwrapped", async () => {
    for (const state of ["failed", "final"] as const) {
      const view = mount(
        <LiveTailBorder state={state}>
          <span>tail</span>
        </LiveTailBorder>,
      );
      await flush();

      expect(view.container.textContent).toContain("tail");
      expect(view.container.querySelector("[data-animate]")).toBeNull();

      await view.unmount();
    }
  });

  it("disables animation when reduced motion is requested", async () => {
    const view = mount(
      <LiveTailBorder state="streaming" progress={{ steps: 2, done: 1 }} reducedMotion>
        <span>tail</span>
      </LiveTailBorder>,
    );
    await flush();

    const ring = view.container.querySelector('[data-animate]');
    expect(ring).not.toBeNull();
    expect(ring?.getAttribute("data-animate")).toBe("false");

    await view.unmount();
  });

  it("honors the media query when no prop is supplied", async () => {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;

    const view = mount(
      <LiveTailBorder state="pending">
        <span>tail</span>
      </LiveTailBorder>,
    );
    await flush();

    const ring = view.container.querySelector('[data-animate]');
    expect(ring?.getAttribute("data-animate")).toBe("false");

    await view.unmount();
    window.matchMedia = original;
  });
});

describe("import guard", () => {
  function sourceDir(): string {
    try {
      const url = new URL("../", import.meta.url);
      if (url.protocol === "file:") return fileURLToPath(url);
    } catch {
      // happy-dom serves a non-file URL; fall through to the vitest root.
    }
    const candidates = [join(process.cwd(), "src"), join(process.cwd(), "app-react", "src")];
    return candidates.find((path) => existsSync(path)) ?? candidates[0];
  }

  const SRC = sourceDir();

  function files(dir: string): string[] {
    const result: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) result.push(...files(path));
      else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) result.push(path);
    }
    return result;
  }

  it("is imported only by its own module, its test, the dev-only kitchen sink, and the live tail", () => {
    const allowed = [
      "src/windows/live-tail-border.tsx",
      "src/windows/live-tail-border.test.tsx",
      "src/dev/kitchen-sink.tsx",
      "src/chat/stream/live-tail.tsx",
    ];
    const offenders: string[] = [];
    for (const path of files(SRC)) {
      const normalized = path.split("\\").join("/");
      if (allowed.some((suffix) => normalized.endsWith(suffix))) continue;
      if (readFileSync(path, "utf8").includes("live-tail-border")) offenders.push(path);
    }
    expect(offenders).toEqual([]);
  });
});
