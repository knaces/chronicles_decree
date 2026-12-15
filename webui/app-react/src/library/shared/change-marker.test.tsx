// @vitest-environment happy-dom
// The changed-field marker (ui-collections-guided.md 5.4/6.1): absent when the
// baseline matches, accent when the draft differs, the variant shade only for a
// guided-origin path. The changed verdict is the form's own `isDirty`.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { MantineProvider } from "@mantine/core";
import type { DraftController } from "../../editor/draft-controller";
import { ChangeMarker, useFieldChanged } from "./change-marker";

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

function fakeDraft(isDirty: (path: string) => boolean): DraftController {
  const form = { isDirty: vi.fn(isDirty) } as unknown as DraftController["form"];
  return { form } as unknown as DraftController;
}

describe("ChangeMarker", () => {
  it("renders nothing while the baseline matches", async () => {
    const view = await mount(<ChangeMarker changed={false} />);
    try {
      expect(view.container.querySelector("[data-ui-change-marker]")).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("marks a draft edit with the accent, unshaded", async () => {
    const view = await mount(<ChangeMarker changed />);
    try {
      const marker = view.container.querySelector("[data-ui-change-marker]");
      expect(marker).not.toBeNull();
      expect(marker?.getAttribute("data-ui-guided")).toBeNull();
      expect(marker?.getAttribute("style")).toContain("--ui-accent");
    } finally {
      await view.unmount();
    }
  });

  it("uses the guided shade only for a guided-origin path", async () => {
    const view = await mount(<ChangeMarker changed guided />);
    try {
      const marker = view.container.querySelector("[data-ui-change-marker]");
      expect(marker?.getAttribute("data-ui-guided")).toBe("true");
      expect(marker?.getAttribute("style")).toContain("opacity");
    } finally {
      await view.unmount();
    }
  });
});

describe("useFieldChanged", () => {
  it("reads the form's dirty verdict for the channel field", async () => {
    const draft = fakeDraft((path) => path === "values.name");

    function Probe(): ReactElement {
      const bare = useFieldChanged(draft, "values", "");
      const field = useFieldChanged(draft, "values", "name");
      const other = useFieldChanged(draft, "values", "note");
      return (
        <span
          data-ui-probe={`${bare ? "1" : "0"}${field ? "1" : "0"}${other ? "1" : "0"}`}
        />
      );
    }

    const view = await mount(<Probe />);
    try {
      // A bare path asks for the channel itself; a field path is `channel.field`.
      expect(view.container.querySelector("[data-ui-probe]")?.getAttribute("data-ui-probe")).toBe(
        "010",
      );
      expect(draft.form.isDirty).toHaveBeenCalledWith("values");
      expect(draft.form.isDirty).toHaveBeenCalledWith("values.name");
    } finally {
      await view.unmount();
    }
  });
});
