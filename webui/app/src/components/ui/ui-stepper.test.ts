// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { UiStepper } from "./ui-stepper";
import "./ui-stepper";

function mount(items: UiStepper["steps"]): UiStepper {
  const el = document.createElement("ui-stepper") as UiStepper;
  el.steps = items;
  document.body.appendChild(el);
  return el;
}

function steps() {
  return [
    { id: "universe", label: "Universe", description: "Shell", status: "done" as const },
    { id: "scenarios", label: "Scenarios", status: "pending" as const },
    { id: "greetings", label: "Greetings", status: "error" as const },
    { id: "review", label: "Review", disabled: true },
  ];
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("ui-stepper", () => {
  it("renders steps, the active step, and status markers", async () => {
    const el = mount(steps());
    el.active = "scenarios";
    await el.updateComplete;
    const buttons = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>(".step")];
    expect(buttons).toHaveLength(4);
    expect(buttons[1].getAttribute("aria-current")).toBe("step");
    expect(buttons[0].getAttribute("aria-current")).toBeNull();
    expect(buttons[0].querySelector(".marker")!.textContent!.trim()).toBe("✓");
    expect(buttons[2].querySelector(".marker")!.textContent!.trim()).toBe("!");
    expect(buttons[3].disabled).toBe(true);
  });

  it("emits step-select and ignores the active or disabled step", async () => {
    const el = mount(steps());
    el.active = "universe";
    await el.updateComplete;
    const selected: string[] = [];
    el.addEventListener("step-select", (e) => selected.push((e as CustomEvent<string>).detail));
    const buttons = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>(".step")];
    buttons[0].click();
    buttons[2].click();
    buttons[3].click();
    expect(selected).toEqual(["greetings"]);
  });

  it("uses a roving tab stop and skips disabled steps when the active is disabled", async () => {
    const el = mount(steps());
    el.active = "review";
    await el.updateComplete;
    const buttons = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>(".step")];
    expect(buttons.map((button) => button.tabIndex)).toEqual([0, -1, -1, -1]);
  });
});
