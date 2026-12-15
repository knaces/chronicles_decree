// @vitest-environment happy-dom
// Turn-detail overview (ui-remaining-surfaces.md 13 P5.4a row 14): every stat,
// every absent-field fallback, and the owner label derived from `member` plus
// `meta.owner_kind` (this reader fetches no roster). The summary/compressed
// stats exist only when the server set them.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { MantineProvider } from "@mantine/core";
import type { ChatTurn } from "../../chat/data/wire";
import { fakeTurn } from "../../test/chat-server";
import { formatDuration, ownerLabel, TurnOverview } from "./overview";

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

async function mount(element: ReactElement): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<MantineProvider>{element}</MantineProvider>);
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

const FULL = fakeTurn({
  id: 7,
  position: 120,
  ts: 1_700_000_000,
  role: "assistant",
  member: null,
  text: "The gate is open.",
  origin: "party:2",
  summary: "It rained.",
  compressed: true,
  compressed_text: "It rained hard.",
  meta: {
    owner_kind: "assistant",
    job_id: "job-42",
    prompt: {
      prompt_tokens: 900,
      completion_tokens: 50,
      total_tokens: 950,
      model: "gpt-x",
      connection_id: 3,
      source: "usage",
      stale: true,
    },
  },
});

const MINIMAL = fakeTurn({
  id: 3,
  position: 1,
  ts: 0,
  role: "user",
  member: 0,
  text: "hi",
  meta: { owner_kind: "user" },
});

function stat(container: ParentNode, field: string): string {
  return (container.querySelector(`[data-ui-turn-stat="${field}"]`)?.textContent ?? "").trim();
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("turn detail overview", () => {
  it("renders every stat of a fully populated row", async () => {
    const view = await mount(<TurnOverview row={FULL} />);
    try {
      expect(view.container.querySelector('[data-ui-turn-section="overview"]')).not.toBeNull();
      expect(stat(view.container, "id")).toContain("7");
      expect(stat(view.container, "role")).toContain("assistant");
      expect(stat(view.container, "origin")).toContain("party:2");
      expect(stat(view.container, "owner")).toContain("Universe");
      expect(stat(view.container, "position")).toContain("120");
      expect(stat(view.container, "time")).toContain(
        new Date(1_700_000_000_000).toLocaleString(undefined, {
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        }),
      );
      expect(stat(view.container, "prompt-tokens")).toContain("900");
      expect(stat(view.container, "completion-tokens")).toContain("50");
      expect(stat(view.container, "completion-tokens")).toContain("total 950");
      expect(stat(view.container, "total-tokens")).toContain("950");
      expect(stat(view.container, "model")).toContain("gpt-x");
      expect(stat(view.container, "connection")).toContain("#3");
      expect(stat(view.container, "job")).toContain("job-42");
      expect(stat(view.container, "token-source")).toContain("provider usage");
      expect(stat(view.container, "stale")).toContain("stale after edit");
      expect(stat(view.container, "summary")).toContain("present");
      expect(stat(view.container, "compressed")).toContain("present");
    } finally {
      await view.unmount();
    }
  });

  it("falls back for absent fields and omits the summary/compressed stats", async () => {
    const view = await mount(<TurnOverview row={MINIMAL} />);
    try {
      expect(stat(view.container, "origin")).toContain("-");
      expect(stat(view.container, "owner")).toContain("You");
      expect(stat(view.container, "time")).toContain("-");
      expect(stat(view.container, "prompt-tokens")).toContain("0");
      expect(stat(view.container, "model")).toContain("-");
      expect(stat(view.container, "connection")).toContain("-");
      expect(stat(view.container, "job")).toContain("-");
      expect(stat(view.container, "token-source")).toContain("-");
      expect(stat(view.container, "stale")).toContain("-");
      expect(view.container.querySelector('[data-ui-turn-stat="summary"]')).toBeNull();
      expect(view.container.querySelector('[data-ui-turn-stat="compressed"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("derives the owner label from member and owner_kind only", () => {
    expect(ownerLabel(MINIMAL)).toBe("You");
    expect(ownerLabel(fakeTurn({ id: 1, position: 1, member: 4 }))).toBe("Member 4");
    expect(ownerLabel(fakeTurn({ id: 2, position: 2, role: "assistant", member: null }))).toBe(
      "Universe",
    );
    expect(ownerLabel(fakeTurn({ id: 3, position: 3, role: "system", member: null }))).toBe(
      "System",
    );
    expect(
      ownerLabel(
        fakeTurn({
          id: 4,
          position: 4,
          role: "assistant",
          member: null,
          meta: { owner_kind: "greeting" } as ChatTurn["meta"],
        }),
      ),
    ).toBe("Greeting");
  });

  it("formats durations in ms below a second and seconds above", () => {
    expect(formatDuration(850)).toBe("850 ms");
    expect(formatDuration(1500)).toBe("1.50 s");
    expect(formatDuration(undefined)).toBe("-");
    expect(formatDuration(-1)).toBe("-");
  });
});
