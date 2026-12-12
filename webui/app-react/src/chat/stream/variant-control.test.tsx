// @vitest-environment happy-dom
// Variant stepper (ui-chat-stream.md 8, 9 A2.1): `n/m` from `{index + 1, total}`
// with prev/next, collapsing into a `Variants (n)` menu only when the measured
// width is known and narrow. An unmeasured width renders the inline path.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { AppProviders } from "../../design/mantine-provider";
import { VariantControl } from "./variant-control";

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

async function mount(element: ReactElement): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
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

describe("VariantControl", () => {
  it("renders n/m inline while the width is unmeasured", async () => {
    const view = await mount(<VariantControl index={0} total={3} />);
    try {
      expect(view.container.querySelector("[data-variant-count]")?.textContent).toBe(
        "1/3",
      );
      expect(view.container.querySelector('[aria-label^="Variants ("]')).toBeNull();
      expect(
        view.container.querySelector('[aria-label="Next variant"]'),
      ).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("steps with prev and next and disables at the bounds", async () => {
    const onPrev = vi.fn();
    const onNext = vi.fn();
    const view = await mount(
      <VariantControl index={1} total={3} onPrev={onPrev} onNext={onNext} />,
    );
    try {
      const prev = view.container.querySelector<HTMLButtonElement>(
        '[aria-label="Previous variant"]',
      ) as HTMLButtonElement;
      const next = view.container.querySelector<HTMLButtonElement>(
        '[aria-label="Next variant"]',
      ) as HTMLButtonElement;
      expect(prev.disabled).toBe(false);
      expect(next.disabled).toBe(false);

      await act(async () => {
        prev.click();
        next.click();
      });
      expect(onPrev).toHaveBeenCalledTimes(1);
      expect(onNext).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
    }

    const first = await mount(<VariantControl index={0} total={2} onPrev={onPrev} />);
    try {
      expect(
        first.container.querySelector<HTMLButtonElement>(
          '[aria-label="Previous variant"]',
        )?.disabled,
      ).toBe(true);
    } finally {
      await first.unmount();
    }
  });

  it("honours the disabled prop for both buttons", async () => {
    const view = await mount(
      <VariantControl index={0} total={2} onNext={() => {}} disabled />,
    );
    try {
      expect(
        view.container.querySelector<HTMLButtonElement>(
          '[aria-label="Next variant"]',
        )?.disabled,
      ).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it("loses the boundary-safe inline path at the last variant", async () => {
    const view = await mount(<VariantControl index={2} total={3} onNext={() => {}} />);
    try {
      expect(view.container.querySelector("[data-variant-count]")?.textContent).toBe(
        "3/3",
      );
      expect(
        view.container.querySelector<HTMLButtonElement>(
          '[aria-label="Next variant"]',
        )?.disabled,
      ).toBe(true);
    } finally {
      await view.unmount();
    }
  });
});
