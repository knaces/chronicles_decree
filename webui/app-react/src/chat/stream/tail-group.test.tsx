// @vitest-environment happy-dom
// Tail group (ui-chat-stream.md 8, 8.1, 9 A2.2): header composition, the
// live/sealed connector, party nesting and disclosure, per-message variants,
// stream-ui reasoning/media toggles, store-owned live slots, reserved
// placeholders, and system rows in the details popover.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../../design/mantine-provider";
import { createStageTextStore } from "./stage-text";
import { createStreamUi } from "../state/stream-ui";
import { TailGroup } from "./tail-group";
import type { MenuAction } from "../../shell/menu";
import type { MediaItem } from "./media-block";
import { makeTurn } from "../../test/stream-fixtures";
import type {
  ChatTurn,
  Placeholder,
  StageAnnotation,
  TailAnnotation,
  TailRow,
  TurnItem,
} from "./types";

interface Mounted {
  container: HTMLDivElement;
  render(next: ReactElement): Promise<void>;
  unmount(): Promise<void>;
}

async function mount(element: ReactElement): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const render = async (next: ReactElement): Promise<void> => {
    await act(async () => {
      root.render(<AppProviders>{next}</AppProviders>);
    });
  };
  await render(element);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return {
    container,
    render,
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

function item(ordinal: number): TurnItem {
  return {
    kind: "turn",
    key: "turn:1",
    ordinal,
    opener: makeTurn({ id: 1, role: "user", text: "prompt" }),
    tail: [],
    annotation: null,
  };
}

function row(partial: {
  id: number;
  stage: TailRow["stage"];
  text: string;
  member?: number | null;
  provisional?: boolean;
  stale?: boolean;
  edited?: boolean;
}): TailRow {
  return {
    row: makeTurn({
      id: partial.id,
      text: partial.text,
      member: partial.member ?? null,
      meta: {
        slot:
          partial.stage === "party"
            ? `party:${partial.member ?? 1}`
            : partial.stage === "followup"
              ? "universe:1"
              : "main",
        ...(partial.stale ? { prompt: { stale: true } } : {}),
        ...(partial.edited ? { edited: true } : {}),
      },
    }),
    stage: partial.stage,
    provisional: partial.provisional ?? false,
  };
}

function annotation(stages: StageAnnotation[], pending = true): TailAnnotation {
  return { stages, pending };
}

function stage(overrides: Partial<StageAnnotation> = {}): StageAnnotation {
  return {
    stage: "primary",
    member: null,
    candidates: [""],
    index: 0,
    pending: true,
    ...overrides,
  };
}

interface BaseOptions {
  rows?: TailRow[];
  placeholders?: Placeholder[];
  annotation?: TailAnnotation | null;
  stageText?: ReturnType<typeof createStageTextStore>;
  ui?: ReturnType<typeof createStreamUi>;
  systemRows?: ChatTurn[];
  onGrowth?: () => void;
  onVariant?: (row: TailRow, delta: -1 | 1) => void;
  reasoningFor?: (row: TailRow) => string | null;
  mediaFor?: (row: TailRow) => MediaItem[] | null;
}

function base(options: BaseOptions = {}) {
  return {
    item: item(2),
    rows: options.rows ?? [],
    placeholders: options.placeholders ?? [],
    annotation: options.annotation ?? null,
    stageText: options.stageText ?? createStageTextStore(),
    ui: options.ui ?? createStreamUi(),
    systemRows: options.systemRows ?? [],
    groupActions: [] as MenuAction[],
    onGrowth: options.onGrowth ?? (() => {}),
    onVariant: options.onVariant,
    reasoningFor: options.reasoningFor,
    mediaFor: options.mediaFor,
  };
}

describe("TailGroup", () => {
  it("composes the header from the stages and nests party replies", async () => {
    const rows = [
      row({ id: 2, stage: "primary", text: "spine" }),
      row({ id: 3, stage: "party", member: 1, text: "p1" }),
      row({ id: 4, stage: "party", member: 2, text: "p2" }),
    ];
    const view = await mount(<TailGroup {...base({ rows })} />);
    try {
      expect(
        view.container.querySelector('[data-ui-surface="chat-tail"]'),
      ).not.toBeNull();
      expect(view.container.textContent).toContain("Turn 2");
      expect(
        view.container.querySelector("[data-stream-composition]")?.textContent,
      ).toBe("Universe + Party (2)");
      expect(view.container.querySelectorAll("[data-ui-surface=chat-message]")).toHaveLength(3);
      const party = view.container.querySelector("[data-stream-party]");
      expect(party?.textContent).toContain("p1");
      expect(party?.textContent).toContain("p2");

      const connector = view.container.querySelector<HTMLElement>(
        "[data-stream-connector]",
      );
      expect(connector?.style.borderLeftColor).toBe("var(--ui-border)");
    } finally {
      await view.unmount();
    }
  });

  it("uses the live connector colour only while annotated", async () => {
    const view = await mount(
      <TailGroup
        {...base({
          annotation: annotation([stage()]),
          placeholders: [{ stage: "primary", member: null, afterRowId: 1, reservedPosition: 5 }],
        })}
      />,
    );
    try {
      const connector = view.container.querySelector<HTMLElement>(
        "[data-stream-connector]",
      );
      expect(connector?.style.borderLeftColor).toBe("var(--ui-accent-soft)");
    } finally {
      await view.unmount();
    }
  });

  it("collapses the party sub-group to a reply count", async () => {
    const rows = [
      row({ id: 2, stage: "party", member: 1, text: "p1" }),
      row({ id: 3, stage: "party", member: 2, text: "p2" }),
    ];
    const view = await mount(<TailGroup {...base({ rows })} />);
    try {
      const toggle = view.container.querySelector<HTMLButtonElement>(
        "[data-stream-party-toggle]",
      );
      expect(toggle?.getAttribute("aria-expanded")).toBe("true");
      await act(async () => {
        toggle?.click();
      });
      expect(toggle?.getAttribute("aria-expanded")).toBe("false");
      expect(toggle?.textContent).toContain("Party: 2 replies");
      expect(view.container.querySelectorAll("[data-ui-surface=chat-message]")).toHaveLength(0);
      expect(
        view.container.querySelector("[data-stream-composition]")?.textContent,
      ).toBe("Universe + Party: 2 replies");
    } finally {
      await view.unmount();
    }
  });

  it("keeps the party toggle's controlled body resolvable and stable", async () => {
    const rows = [
      row({ id: 2, stage: "party", member: 1, text: "p1" }),
      row({ id: 3, stage: "party", member: 2, text: "p2" }),
    ];
    const view = await mount(<TailGroup {...base({ rows })} />);
    try {
      const toggle = view.container.querySelector<HTMLButtonElement>(
        "[data-stream-party-toggle]",
      );
      const controls = toggle?.getAttribute("aria-controls") ?? "";
      expect(controls).not.toBe("");
      const body = document.getElementById(controls);
      expect(body).not.toBeNull();
      expect(body?.hasAttribute("hidden")).toBe(false);
      expect(body?.textContent).toContain("p1");
      expect(body?.textContent).toContain("p2");

      await act(async () => {
        toggle?.click();
      });

      // The same element is still the controlled body, now hidden and empty.
      const collapsedBody = document.getElementById(
        toggle?.getAttribute("aria-controls") ?? "",
      );
      expect(collapsedBody).toBe(body);
      expect(collapsedBody?.hasAttribute("hidden")).toBe(true);
      expect(collapsedBody?.textContent).toBe("");
    } finally {
      await view.unmount();
    }
  });

  it("shows a variant control only for a multi-candidate committed row", async () => {
    const primary = row({ id: 2, stage: "primary", text: "selected" });
    const onVariant = vi.fn();
    const live = annotation([stage({ candidates: ["selected", "other"], index: 0 })]);
    const view = await mount(
      <TailGroup {...base({ rows: [primary], annotation: live, onVariant })} />,
    );
    try {
      expect(view.container.querySelector("[data-variant-count]")?.textContent).toBe(
        "1/2",
      );
      const next = view.container.querySelector<HTMLButtonElement>(
        '[aria-label="Next variant"]',
      );
      await act(async () => {
        next?.click();
      });
      expect(onVariant).toHaveBeenCalledWith(primary, 1);
    } finally {
      await view.unmount();
    }
  });

  it("hydrates reasoning and media from the ui store per row", async () => {
    const rows = [row({ id: 9, stage: "primary", text: "body" })];
    const ui = createStreamUi();
    const view = await mount(
      <TailGroup
        {...base({
          rows,
          ui,
          reasoningFor: () => "reasoning text",
          mediaFor: () => [
            { id: "m1", url: "/a.png", alt: "scene", width: 4, height: 3 },
          ],
        })}
      />,
    );
    try {
      const reasoningBody = view.container.querySelector<HTMLElement>(
        "[data-reasoning-body]",
      );
      expect(reasoningBody?.getAttribute("data-reasoning-body")).toBe("collapsed");

      const toggle = view.container.querySelector<HTMLButtonElement>(
        "[data-reasoning-toggle]",
      );
      await act(async () => {
        toggle?.click();
      });
      expect(ui.getState().reasoning["9"]).toBe(true);
      expect(
        view.container
          .querySelector("[data-reasoning-body]")
          ?.getAttribute("data-reasoning-body"),
      ).toBe("expanded");

      const mediaToggle = view.container.querySelector<HTMLButtonElement>(
        "[data-media-toggle]",
      );
      await act(async () => {
        mediaToggle?.click();
      });
      expect(ui.getState().media["9"]).toBe(true);
      expect(view.container.querySelector("[data-media-list]")).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("renders the live slot from stage text and reports growth", async () => {
    const stageText = createStageTextStore({ main: "" });
    const onGrowth = vi.fn();
    const onText = vi.fn();
    const live = annotation([stage()]);
    const view = await mount(
      <TailGroup {...base({ annotation: live, stageText, onGrowth })} onText={onText} />,
    );
    try {
      expect(view.container.querySelector("[data-stream-placeholder]")).toBeNull();
      await act(async () => {
        stageText.append("main", "hello");
      });
      expect(view.container.textContent).toContain("hello");
      expect(view.container.querySelector("[data-stream-caret]")).not.toBeNull();
      expect(onGrowth).toHaveBeenCalled();
      expect(onText).toHaveBeenLastCalledWith("primary", "hello");
    } finally {
      await view.unmount();
    }
  });

  it("renders a reserved placeholder when the stage has no text", async () => {
    const placeholders: Placeholder[] = [
      { stage: "party", member: 1, afterRowId: 1, reservedPosition: 7 },
    ];
    const view = await mount(
      <TailGroup
        {...base({ annotation: annotation([stage({ stage: "party", member: 1 })]), placeholders })}
      />,
    );
    try {
      const box = view.container.querySelector<HTMLElement>(
        "[data-stream-placeholder]",
      );
      expect(box).not.toBeNull();
      expect(box?.style.height).toBe("72px");
    } finally {
      await view.unmount();
    }
  });

  it("keeps system rows out of the message list and in the details popover", async () => {
    const systemRows = [
      makeTurn({
        id: 40,
        role: "system",
        text: "lore entry",
        origin: "lore",
        position: 1234,
        meta: { system: true },
      }),
    ];
    const view = await mount(<TailGroup {...base({ systemRows })} />);
    try {
      expect(view.container.querySelector('[data-ui-surface="chat-message"]')).toBeNull();
      expect(view.container.textContent).not.toContain("lore entry");

      const details = view.container.querySelector<HTMLButtonElement>(
        '[aria-label="Details"]',
      );
      expect(details).not.toBeNull();
      await act(async () => {
        details?.click();
      });
      const entry = document.body.querySelector<HTMLElement>("[data-system-row]");
      expect(entry).not.toBeNull();
      expect(entry?.textContent).toContain("system");
      expect(entry?.textContent).toContain("origin lore");
      expect(entry?.textContent).toContain("position 1234");
      expect(entry?.textContent).toContain("lore entry");
    } finally {
      await view.unmount();
    }
  });

  it("marks a stale row from its prompt meta", async () => {
    const rows = [row({ id: 5, stage: "primary", text: "old", stale: true })];
    const view = await mount(<TailGroup {...base({ rows })} />);
    try {
      expect(view.container.textContent).toContain("Stale");
    } finally {
      await view.unmount();
    }
  });

  it("shows the Edited badge only on committed edited rows", async () => {
    const rows = [
      row({ id: 5, stage: "primary", text: "refined", edited: true }),
      row({ id: 6, stage: "primary", text: "plain" }),
      row({
        id: 7,
        stage: "party",
        member: 1,
        text: "streaming",
        edited: true,
        provisional: true,
      }),
    ];
    const view = await mount(<TailGroup {...base({ rows })} />);
    try {
      const card = (id: number) =>
        view.container.querySelector<HTMLElement>(
          `[data-ui-surface="chat-message"][data-stream-row="${id}"]`,
        );
      expect(card(5)?.textContent).toContain("Edited");
      expect(card(6)?.textContent).not.toContain("Edited");
      expect(card(7)?.textContent).not.toContain("Edited");
    } finally {
      await view.unmount();
    }
  });

  it("fits the details popover inside a 320px viewport", async () => {
    const systemRows = [
      makeTurn({ id: 40, role: "system", text: "lore entry", meta: { system: true } }),
    ];
    const view = await mount(<TailGroup {...base({ systemRows })} />);
    try {
      const details = view.container.querySelector<HTMLButtonElement>('[aria-label="Details"]');
      await act(async () => {
        details?.click();
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      const panel = document.body.querySelector<HTMLElement>("[data-stream-details-panel]");
      const dropdown = panel?.parentElement;
      // The dropdown may never exceed the viewport; happy-dom does not keep a
      // `width: min(...)` inline value, so the max-width is the observable guard.
      expect(dropdown?.style.maxWidth).toBe("92vw");
    } finally {
      await view.unmount();
    }
  });
});
