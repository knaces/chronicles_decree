// @vitest-environment happy-dom
// The one section strip (ui-collections-guided.md 5.7): one `[role="tablist"]`
// per rendered editor, the segmented preset for a Form/JSON switch, and the
// surface-owned active id.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { MantineProvider } from "@mantine/core";
import { SectionTabs } from "./section-tabs";
import type { SectionTab } from "./section-tabs";

const SECTIONS: SectionTab[] = [
  { id: "general", label: "General" },
  { id: "lore", label: "Lore" },
  { id: "advanced", label: "Advanced" },
];

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

async function mount(node: ReactElement): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<MantineProvider>{node}</MantineProvider>);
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

describe("SectionTabs", () => {
  it("renders one tablist for the whole editor", async () => {
    const view = await mount(
      <SectionTabs sections={SECTIONS} active="lore" onChange={() => {}} />,
    );
    try {
      expect(view.container.querySelectorAll('[role="tablist"]')).toHaveLength(1);
      const tabs = view.container.querySelectorAll('[role="tab"]');
      expect(tabs).toHaveLength(3);
      expect(tabs[1]?.getAttribute("aria-selected")).toBe("true");
      expect(
        view.container
          .querySelector("[data-ui-section-tabs]")
          ?.getAttribute("data-ui-section-tabs"),
      ).toBe("strip");
    } finally {
      await view.unmount();
    }
  });

  it("reports a section change to the surface", async () => {
    const onChange = vi.fn();
    const view = await mount(
      <SectionTabs sections={SECTIONS} active="general" onChange={onChange} />,
    );
    try {
      const advanced = Array.from(
        view.container.querySelectorAll<HTMLElement>('[role="tab"]'),
      ).find((tab) => tab.textContent === "Advanced");
      expect(advanced).toBeDefined();
      await act(async () => {
        advanced?.click();
      });
      expect(onChange).toHaveBeenCalledWith("advanced");
    } finally {
      await view.unmount();
    }
  });

  it("uses one tablist per editor, whichever preset the editor renders", async () => {
    const strip = await mount(
      <SectionTabs sections={SECTIONS} active="general" onChange={() => {}} />,
    );
    try {
      expect(strip.container.querySelectorAll('[role="tablist"]')).toHaveLength(1);
    } finally {
      await strip.unmount();
    }

    const segmented = await mount(
      <SectionTabs
        sections={[
          { id: "form", label: "Form" },
          { id: "json", label: "JSON" },
        ]}
        active="form"
        onChange={() => {}}
        variant="segmented"
      />,
    );
    try {
      // The Form/JSON switch replaces the section strip, never joins it.
      expect(segmented.container.querySelectorAll('[role="tablist"]')).toHaveLength(1);
      expect(
        segmented.container
          .querySelector("[data-ui-section-tabs]")
          ?.getAttribute("data-ui-section-tabs"),
      ).toBe("segmented");
    } finally {
      await segmented.unmount();
    }
  });

  it("renders nothing for an empty section list", async () => {
    const view = await mount(<SectionTabs sections={[]} active="" onChange={() => {}} />);
    try {
      expect(view.container.querySelectorAll('[role="tablist"]')).toHaveLength(0);
    } finally {
      await view.unmount();
    }
  });
});
