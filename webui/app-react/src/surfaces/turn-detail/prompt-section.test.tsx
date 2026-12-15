// @vitest-environment happy-dom
// Turn-detail section bodies (ui-remaining-surfaces.md 13 P5.4a row 15): Original
// open on mount, every other body mounted on first expand, each absent-field
// fallback verbatim from the legacy reader, and the `renderPrompt` rows.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { MantineProvider } from "@mantine/core";
import { fakeTurn } from "../../test/chat-server";
import {
  NO_COMPRESSED,
  NO_PROMPT,
  NO_SUMMARY,
  NO_THINKING,
  TurnSections,
} from "./prompt-section";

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

function body(container: ParentNode, id: string): Element | null {
  return container.querySelector(`[data-ui-turn-section-body="${id}"]`);
}

function toggle(container: ParentNode, id: string): Element | null {
  return container.querySelector(`[data-ui-turn-section-toggle="${id}"]`);
}

async function expand(container: ParentNode, id: string): Promise<void> {
  const node = toggle(container, id);
  if (!node) throw new Error(`no toggle for ${id}`);
  await act(async () => {
    (node as HTMLElement).click();
  });
}

function promptField(container: ParentNode, field: string): string {
  return (
    container.querySelector(`[data-ui-turn-prompt-field="${field}"]`)?.textContent ?? ""
  ).trim();
}

const ROW = fakeTurn({
  id: 7,
  position: 100,
  role: "assistant",
  member: null,
  text: "The gate is open.",
  summary: "It rained.",
  compressed: true,
  compressed_text: "It rained hard.",
  meta: {
    slot: "main",
    job_id: "job-42",
    extra: { reasoning: "  count the guards first  " },
    prompt: {
      prompt_tokens: 900,
      completion_tokens: 50,
      total_tokens: 950,
      cache_read_tokens: 750,
      cache_creation_tokens: 250,
      time_to_generate_ms: 1500,
      first_token_ms: 200,
      generated_at: 1_700_000_000_000,
      finished_at: 1_700_000_003_000,
      stale: false,
      model: "gpt-x",
      connection_id: 3,
      source: "usage",
    },
  },
});

const EMPTY_PROMPT = fakeTurn({
  id: 8,
  position: 110,
  role: "assistant",
  member: null,
  text: "body",
  meta: { slot: "main", prompt: {} },
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("turn detail sections", () => {
  it("mounts Original only, then one body per expand", async () => {
    const view = await mount(<TurnSections row={ROW} />);
    try {
      expect(body(view.container, "original")?.textContent).toBe("The gate is open.");
      expect(toggle(view.container, "original")?.getAttribute("aria-expanded")).toBe("true");
      for (const id of ["compressed", "summary", "thinking", "prompt"]) {
        expect(body(view.container, id), id).toBeNull();
      }

      await expand(view.container, "compressed");
      expect(toggle(view.container, "compressed")?.getAttribute("aria-expanded")).toBe("true");
      expect(body(view.container, "compressed")?.textContent).toBe("It rained hard.");

      await expand(view.container, "summary");
      expect(body(view.container, "summary")?.textContent).toBe("It rained.");

      await expand(view.container, "thinking");
      expect(body(view.container, "thinking")?.textContent).toBe("count the guards first");
    } finally {
      await view.unmount();
    }
  });

  it("keeps the legacy reasons for an uncompressed, unsummarized row", async () => {
    const row = fakeTurn({ id: 4, position: 10, role: "assistant", member: null, text: "x" });
    const view = await mount(<TurnSections row={row} />);
    try {
      await expand(view.container, "compressed");
      expect(body(view.container, "compressed")?.textContent).toBe(NO_COMPRESSED);
      await expand(view.container, "summary");
      expect(body(view.container, "summary")?.textContent).toBe(NO_SUMMARY);
      await expand(view.container, "thinking");
      expect(body(view.container, "thinking")?.textContent).toBe(NO_THINKING);
      await expand(view.container, "prompt");
      expect(body(view.container, "prompt")?.textContent).toBe(NO_PROMPT);
    } finally {
      await view.unmount();
    }
  });

  it("renders every prompt row of a populated prompt meta", async () => {
    const view = await mount(<TurnSections row={ROW} />);
    try {
      await expand(view.container, "prompt");
      expect(promptField(view.container, "prompt-tokens")).toContain("900");
      expect(promptField(view.container, "completion-tokens")).toContain("50");
      expect(promptField(view.container, "completion-tokens")).toContain("total 950");
      expect(promptField(view.container, "total-tokens")).toContain("950");
      expect(promptField(view.container, "cache")).toContain("read 750 / created 250");
      expect(promptField(view.container, "cache-ratio")).toContain(
        "75% of reported cache tokens were reads",
      );
      expect(promptField(view.container, "time-to-generate")).toContain("1.50 s");
      expect(promptField(view.container, "first-token")).toContain("200 ms");
      expect(promptField(view.container, "generated")).toContain(
        new Date(1_700_000_000_000).toLocaleString(),
      );
      expect(promptField(view.container, "finished")).toContain(
        new Date(1_700_000_003_000).toLocaleString(),
      );
      expect(promptField(view.container, "model")).toContain("gpt-x");
      expect(promptField(view.container, "connection")).toContain("#3");
      expect(promptField(view.container, "token-source")).toContain("provider usage");
      expect(promptField(view.container, "job")).toContain("job-42");
      expect(
        view.container.querySelector('[data-ui-turn-prompt-status="current"]'),
      ).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("falls back per field for an empty prompt meta", async () => {
    const view = await mount(<TurnSections row={EMPTY_PROMPT} />);
    try {
      await expand(view.container, "prompt");
      expect(promptField(view.container, "prompt-tokens")).toContain("0");
      expect(promptField(view.container, "completion-tokens")).toContain("0");
      expect(promptField(view.container, "total-tokens")).toContain("0");
      expect(promptField(view.container, "cache")).toContain("none reported");
      expect(promptField(view.container, "cache-ratio")).toContain(
        "read tokens are billed at the cached rate",
      );
      expect(promptField(view.container, "time-to-generate")).toContain("-");
      expect(promptField(view.container, "first-token")).toContain("-");
      expect(promptField(view.container, "generated")).toContain("-");
      expect(promptField(view.container, "finished")).toContain("-");
      expect(promptField(view.container, "model")).toContain("-");
      expect(promptField(view.container, "connection")).toContain("-");
      expect(promptField(view.container, "token-source")).toContain("tokenizer estimate");
      expect(promptField(view.container, "job")).toContain("-");
    } finally {
      await view.unmount();
    }
  });

  it("marks a stale prompt and hides the reasoning hook when absent", async () => {
    const row = fakeTurn({
      id: 5,
      position: 20,
      role: "assistant",
      member: null,
      text: "x",
      meta: { slot: "main", prompt: { stale: true } },
    });
    const view = await mount(<TurnSections row={row} />);
    try {
      await expand(view.container, "prompt");
      expect(
        view.container.querySelector('[data-ui-turn-prompt-status="stale"]')?.textContent,
      ).toContain("stale after edit");
      await expand(view.container, "thinking");
      expect(body(view.container, "thinking")?.textContent).toBe(NO_THINKING);
    } finally {
      await view.unmount();
    }
  });
});
