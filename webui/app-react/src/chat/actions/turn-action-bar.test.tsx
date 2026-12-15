// @vitest-environment happy-dom
// Turn action bar (ui-composer-jobs.md C-13 5.13.1/5.13.3/5.13.4, C-17, P2-9,
// P2-10): the T0 row is icon-only with names at 320, `data-ui-state` comes from
// coverage alone, the kebab and the `"turn"` menu source resolve one array, and
// a supplied bar replaces the card kebab without changing the default DOM.

import { act } from "react";
import type { ReactElement, ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../../design/mantine-provider";
import { resolveMenuActions } from "../../shell/menu";
import type { MenuAction } from "../../shell/menu";
import { makeTurn } from "../../test/stream-fixtures";
import { BoundaryCard } from "../stream/boundary-card";
import { GreetingCard } from "../stream/greeting-card";
import { MessageCard } from "../stream/message-card";
import { createStageTextStore } from "../stream/stage-text";
import { TailGroup } from "../stream/tail-group";
import type { TurnItem } from "../stream/types";
import { createStreamUi } from "../state/stream-ui";
import { restActions } from "./action-groups";
import { registerTurnMenuSource } from "./register";
import { TurnActionBar } from "./turn-action-bar";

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
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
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

const ROW = makeTurn({ id: 12, role: "user", text: "prompt text" });

function action(id: string, label: string, overrides: Partial<MenuAction> = {}) {
  return { id, label, run: vi.fn(), ...overrides };
}

function currentTurnActions(): MenuAction[] {
  return [
    action("copy", "Copy"),
    action("edit", "Edit"),
    action("r2", "Regenerate reply"),
    action("regenerate-party", "Regenerate party block"),
    action("r4", "Regenerate this turn"),
    action("r6", "Delete reply", { danger: true }),
    action("stop", "Stop generation"),
  ];
}

function menuItems(): HTMLElement[] {
  return Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'));
}

function menuLabels(): string[] {
  return menuItems().map((node) => node.textContent ?? "");
}

describe("TurnActionBar", () => {
  it("turn-t0-320: the current row keeps four named icons and one kebab", async () => {
    const actions = currentTurnActions();
    const view = await mount(
      <TurnActionBar actions={actions} variant="primary-current" compact />,
    );
    try {
      const root = view.container.querySelector<HTMLElement>(
        '[data-ui-surface="turn-actions"]',
      );
      expect(root).not.toBeNull();
      expect(root?.getAttribute("data-ui-state")).toBe("idle");
      expect(root?.getAttribute("role")).toBe("toolbar");

      const labels = ["Edit", "Regenerate reply", "Copy", "Delete reply"];
      for (const label of labels) {
        const button = view.container.querySelector<HTMLButtonElement>(
          `button[aria-label="${label}"]`,
        );
        expect(button, label).not.toBeNull();
        // Compact renders the icon only; the name still rides on aria-label.
        expect(button?.textContent).toBe("");
        expect(button?.getAttribute("title")).toBeNull();
      }
      expect(
        view.container.querySelector<HTMLButtonElement>(
          'button[aria-label="More turn actions"]',
        ),
      ).not.toBeNull();
      // The remaining entries never leak into the visible row.
      expect(root?.textContent).not.toContain("Stop");
    } finally {
      await view.unmount();
    }
  });

  it("derives data-ui-state from coverage only, never from a blocked button", async () => {
    const blocked = [action("r2", "Regenerate reply", { disabled: true })];
    const blockedView = await mount(
      <TurnActionBar actions={blocked} variant="primary-current" compact />,
    );
    try {
      const root = blockedView.container.querySelector<HTMLElement>(
        '[data-ui-surface="turn-actions"]',
      );
      // One greyed entry does not move the surface state.
      expect(root?.getAttribute("data-ui-state")).toBe("idle");
      expect(
        blockedView.container.querySelector<HTMLButtonElement>(
          'button[aria-label="Regenerate reply"]',
        )?.disabled,
      ).toBe(true);
    } finally {
      await blockedView.unmount();
    }

    const liveView = await mount(
      <TurnActionBar actions={currentTurnActions()} variant="primary-current" live />,
    );
    try {
      expect(
        liveView.container
          .querySelector('[data-ui-surface="turn-actions"]')
          ?.getAttribute("data-ui-state"),
      ).toBe("blocked");
    } finally {
      await liveView.unmount();
    }
  });

  it("keeps a blocked entry's label and reason (buildMenu owns both)", async () => {
    const actions = [
      action("r4", "Regenerate this turn", {
        disabled: () => true,
        disabledReason: "Generation in progress",
      }),
    ];
    const view = await mount(
      <TurnActionBar actions={actions} variant="tail-group" compact />,
    );
    try {
      const button = view.container.querySelector<HTMLButtonElement>(
        'button[aria-label="Regenerate this turn"]',
      );
      expect(button).not.toBeNull();
      expect(button?.disabled).toBe(true);
      expect(view.container.querySelector('[title="Generation in progress"]')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("menu-kebab-context-identical: the kebab and the turn menu source agree", async () => {
    const regenerateThisTurn = vi.fn();
    const actions = currentTurnActions().map((entry) =>
      entry.id === "r4" ? { ...entry, run: regenerateThisTurn } : entry,
    );
    const unregister = registerTurnMenuSource((target) =>
      restActions(target.actions, target.variant),
    );
    try {
      const view = await mount(
        <TurnActionBar actions={actions} variant="primary-current" />,
      );
      try {
        const kebab = view.container.querySelector<HTMLButtonElement>(
          'button[aria-label="More turn actions"]',
        );
        await act(async () => {
          kebab?.click();
        });
        const rendered = menuLabels();
        expect(rendered).toEqual([
          "Regenerate party block",
          "Regenerate this turn",
          "Stop generation",
        ]);

        const resolved = resolveMenuActions("turn", {
          actions,
          variant: "primary-current",
          live: false,
        });
        expect(resolved.map((entry) => entry.label)).toEqual(rendered);
        expect(resolved.map((entry) => entry.id)).toEqual(
          restActions(actions, "primary-current").map((entry) => entry.id),
        );

        const item = menuItems().find(
          (node) => node.textContent === "Regenerate this turn",
        );
        await act(async () => {
          item?.click();
        });
        expect(regenerateThisTurn).toHaveBeenCalledTimes(1);
      } finally {
        await view.unmount();
      }
    } finally {
      unregister();
    }
  });

  it("ignores an unknown menu target instead of resolving actions", () => {
    const unregister = registerTurnMenuSource(() => [action("copy", "Copy")]);
    try {
      expect(resolveMenuActions("turn", { variant: "sealed" })).toEqual([]);
      expect(resolveMenuActions("turn", null)).toEqual([]);
    } finally {
      unregister();
    }
  });

  it("replaces the card kebab when supplied and leaves it when absent", async () => {
    const actions = currentTurnActions();
    const item: TurnItem = {
      kind: "turn",
      key: "turn:1",
      ordinal: 1,
      opener: makeTurn({ id: 1, role: "user", text: "prompt" }),
      tail: [],
      annotation: null,
    };
    const cards: { name: string; bar: ReactNode; render(node: ReactNode): ReactElement }[] =
      [
        {
          name: "BoundaryCard",
          bar: <TurnActionBar actions={actions} variant="boundary-sealed" />,
          render: (node) => (
            <BoundaryCard row={ROW} ordinal={1} actions={actions} actionBar={node} />
          ),
        },
        {
          name: "GreetingCard",
          bar: <TurnActionBar actions={actions} variant="greeting" />,
          render: (node) => (
            <GreetingCard row={ROW} ordinal={0} actions={actions} actionBar={node} />
          ),
        },
        {
          name: "MessageCard",
          bar: <TurnActionBar actions={actions} variant="primary-sealed" />,
          render: (node) => (
            <MessageCard
              row={ROW}
              stage="primary"
              provisional={false}
              actions={actions}
              actionBar={node}
            />
          ),
        },
        {
          name: "TailGroup",
          bar: <TurnActionBar actions={actions} variant="tail-group" />,
          render: (node) => (
            <TailGroup
              item={item}
              rows={[]}
              placeholders={[]}
              annotation={null}
              stageText={createStageTextStore()}
              ui={createStreamUi()}
              groupActions={actions}
              actionBar={node}
              onGrowth={() => {}}
            />
          ),
        },
      ];

    for (const card of cards) {
      const withBar = await mount(card.render(card.bar));
      try {
        expect(
          withBar.container.querySelector('[data-ui-surface="turn-actions"]'),
          card.name,
        ).not.toBeNull();
        expect(
          withBar.container.querySelector('[aria-label="Message actions"]'),
          card.name,
        ).toBeNull();
        expect(
          withBar.container.querySelector('[aria-label="Tail actions"]'),
          card.name,
        ).toBeNull();
      } finally {
        await withBar.unmount();
      }

      const plain = await mount(card.render(undefined));
      try {
        expect(
          plain.container.querySelector('[data-ui-surface="turn-actions"]'),
          card.name,
        ).toBeNull();
      } finally {
        await plain.unmount();
      }
    }

    // The default kebab exists on the cards that render one (BoundaryCard here).
    const plainBoundary = await mount(
      <BoundaryCard row={ROW} ordinal={1} actions={actions} />,
    );
    try {
      expect(
        plainBoundary.container.querySelector('[aria-label="Message actions"]'),
      ).not.toBeNull();
    } finally {
      await plainBoundary.unmount();
    }
  });
});
