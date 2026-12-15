// @vitest-environment happy-dom
// Context budget meter (ui-remaining-surfaces.md 13 P5.4b row 9): every planner
// group renders read-only, an absent report is a plain line, and `at` is shown
// as the AT token target (budget.go:58), never as a timestamp.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { MantineProvider } from "@mantine/core";
import type { BudgetReport } from "../../chat/data/wire";
import { BudgetMeter } from "./budget-meter";

function report(overrides: Partial<BudgetReport> = {}): BudgetReport {
  return {
    mode: "traditional",
    preset: "balanced",
    compression: "adaptive",
    mcw: 32_000,
    scale: 0.6,
    hard: {
      instruct: 800,
      current_turn: 400,
      recent: 1_200,
      lore: 900,
      lore_baked: 700,
      lore_transient: 50,
    },
    at: 4_096,
    targets: { reserved: 1_000, verbatim: 8_000, compression: 6_000, summary: 4_000 },
    used: {
      verbatim: 7_000,
      compression: 5_000,
      summary: 3_000,
      appends: 400,
      transient_lore: 120,
    },
    summary_on: true,
    hard_error: "protected minimum exceeds the window",
    warnings: ["lore over cap"],
    ...overrides,
  };
}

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

/** The raw value of one meter row (attribute, so no locale dependence). */
function rowValue(container: ParentNode, row: string): string | null {
  return (
    container
      .querySelector(`[data-ui-context-budget-row="${row}"] [data-ui-context-budget-value]`)
      ?.getAttribute("data-ui-context-budget-value") ?? null
  );
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("budget meter", () => {
  it("renders the envelope, mode, every used/targets/hard row, and AT", async () => {
    const view = await mount(
      <BudgetMeter totalTokens={12_000} maxWindow={32_000} budget={report()} />,
    );
    try {
      const root = view.container.querySelector('[data-ui-context-budget="report"]');
      expect(root).not.toBeNull();
      expect(
        root?.querySelector("[data-ui-context-budget-total]")?.getAttribute(
          "data-ui-context-budget-total",
        ),
      ).toBe("12000");

      const mode = root?.querySelector("[data-ui-context-budget-mode]")?.textContent ?? "";
      expect(mode).toContain("traditional");
      expect(mode).toContain("adaptive");
      expect(mode).toContain("balanced");

      expect(rowValue(view.container, "used:verbatim")).toBe("7000");
      expect(rowValue(view.container, "used:compression")).toBe("5000");
      expect(rowValue(view.container, "used:summary")).toBe("3000");
      expect(rowValue(view.container, "used:appends")).toBe("400");
      expect(rowValue(view.container, "used:transient_lore")).toBe("120");

      expect(rowValue(view.container, "targets:reserved")).toBe("1000");
      expect(rowValue(view.container, "targets:verbatim")).toBe("8000");
      expect(rowValue(view.container, "targets:compression")).toBe("6000");
      expect(rowValue(view.container, "targets:summary")).toBe("4000");
      // `at` is the AT bucket in tokens, not a timestamp.
      expect(rowValue(view.container, "targets:at")).toBe("4096");

      expect(rowValue(view.container, "hard:instruct")).toBe("800");
      expect(rowValue(view.container, "hard:current_turn")).toBe("400");
      expect(rowValue(view.container, "hard:recent")).toBe("1200");
      expect(rowValue(view.container, "hard:lore")).toBe("900");
      expect(rowValue(view.container, "hard:lore_baked")).toBe("700");
      expect(rowValue(view.container, "hard:lore_transient")).toBe("50");

      expect(
        root?.querySelector("[data-ui-context-budget-summary]")?.getAttribute(
          "data-ui-context-budget-summary",
        ),
      ).toBe("on");
      expect(root?.querySelector("[data-ui-context-budget-hard-error]")?.textContent).toBe(
        "protected minimum exceeds the window",
      );
      expect(
        root?.querySelector('[data-ui-context-budget-warning="lore over cap"]')?.textContent,
      ).toBe("lore over cap");
    } finally {
      await view.unmount();
    }
  });

  it("reports an absent budget as a plain line, not an error", async () => {
    const view = await mount(<BudgetMeter totalTokens={10} maxWindow={20} />);
    try {
      const root = view.container.querySelector('[data-ui-context-budget="absent"]');
      expect(root).not.toBeNull();
      expect(root?.textContent).toContain("No budget report");
      expect(view.container.querySelector("[data-ui-state]")).toBeNull();
      expect(view.container.querySelector("[data-ui-context-budget-hard-error]")).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("keeps optional flags absent rather than inventing values", async () => {
    const view = await mount(
      <BudgetMeter
        totalTokens={1}
        maxWindow={2}
        budget={report({
          preset: undefined,
          compression: undefined,
          summary_on: false,
          hard_error: undefined,
          warnings: undefined,
          hard: { instruct: 1, current_turn: 2, recent: 3, lore: 4 },
        })}
      />,
    );
    try {
      const root = view.container.querySelector('[data-ui-context-budget="report"]');
      expect(root).not.toBeNull();
      expect(root?.querySelector("[data-ui-context-budget-mode]")?.textContent).toContain(
        "preset -",
      );
      expect(
        root?.querySelector("[data-ui-context-budget-summary]")?.getAttribute(
          "data-ui-context-budget-summary",
        ),
      ).toBe("off");
      expect(root?.querySelector("[data-ui-context-budget-hard-error]")).toBeNull();
      expect(root?.querySelector("[data-ui-context-budget-warnings]")).toBeNull();
      expect(rowValue(view.container, "hard:lore_baked")).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});
