// @vitest-environment happy-dom
import { act } from "react";
import { useRef } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { DOCK_OFFSET_VAR, dockOffsetValue, useDockOffset } from "./use-dock-offset";

interface ObserverHandle {
  trigger(height: number): void;
  disconnected(): boolean;
}

function fakeObserver(): {
  create: (callback: ResizeObserverCallback) => ResizeObserver;
  handle(): ObserverHandle;
} {
  let callback: ResizeObserverCallback | undefined;
  let disconnected = false;
  return {
    create: (next) => {
      callback = next;
      return {
        observe: () => {},
        unobserve: () => {},
        disconnect: () => {
          disconnected = true;
        },
      } as unknown as ResizeObserver;
    },
    handle: () => ({
      trigger(height) {
        callback?.([{ contentRect: { height } } as ResizeObserverEntry], {} as ResizeObserver);
      },
      disconnected: () => disconnected,
    }),
  };
}

function Mount({ observer }: { observer: ReturnType<typeof fakeObserver> }) {
  const ref = useRef<HTMLDivElement>(null);
  useDockOffset(ref, { createObserver: observer.create });
  return <div ref={ref} data-probe style={{ height: 10 }} />;
}

describe("useDockOffset", () => {
  it("writes the measured height and resets on unmount", async () => {
    document.documentElement.style.removeProperty(DOCK_OFFSET_VAR);
    const observer = fakeObserver();
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<Mount observer={observer} />);
    });

    await act(async () => {
      observer.handle().trigger(120);
    });
    expect(document.documentElement.style.getPropertyValue(DOCK_OFFSET_VAR)).toBe("120px");

    await act(async () => {
      root.unmount();
    });
    expect(document.documentElement.style.getPropertyValue(DOCK_OFFSET_VAR)).toBe("0px");
    expect(observer.handle().disconnected()).toBe(true);
    container.remove();
  });

  it("formats non-finite and negative heights as zero", () => {
    expect(dockOffsetValue(Number.NaN)).toBe("0px");
    expect(dockOffsetValue(-4)).toBe("0px");
    expect(dockOffsetValue(88.6)).toBe("89px");
  });
});
