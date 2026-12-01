// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import "./ui-picker-option";
import type { UIPickerOption } from "./ui-picker-option";

async function mount(attrs: Partial<UIPickerOption> = {}): Promise<UIPickerOption> {
  const el = document.createElement("ui-picker-option") as UIPickerOption;
  Object.assign(el, attrs);
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("ui-picker-option", () => {
  it("renders the row content and state", async () => {
    const el = await mount({
      label: "turn",
      meta: "scene turns",
      badge: "default",
      tooltip: "Pick the turn cadence",
      selected: true,
      active: true,
    });

    expect(el.shadowRoot!.querySelector(".label")!.textContent).toBe("turn");
    expect(el.shadowRoot!.querySelector(".meta")!.textContent).toBe("scene turns");
    expect(el.shadowRoot!.querySelector(".badge")!.textContent).toBe("default");
    expect(el.shadowRoot!.querySelector(".row")!.getAttribute("title")).toBe(
      "Pick the turn cadence",
    );
    expect(el.hasAttribute("selected")).toBe(true);
    expect(el.hasAttribute("active")).toBe(true);
  });

  it("emits the action index without selecting the row", async () => {
    const el = await mount({
      label: "turn",
      actions: [{ label: "copy" }, { label: "remove", icon: "trash" }],
    });
    const row = el.shadowRoot!.querySelector(".row")!;
    const rowClick = vi.fn();
    row.addEventListener("click", rowClick);
    const actions = el.shadowRoot!.querySelectorAll<HTMLButtonElement>(".action");
    const emitted: number[] = [];
    el.addEventListener("option-action", (event) => {
      emitted.push((event as CustomEvent<number>).detail);
    });

    actions[1].click();

    expect(emitted).toEqual([1]);
    expect(rowClick).not.toHaveBeenCalled();
    expect(actions[1].querySelector("ui-icon")).not.toBeNull();
  });

  it("omits the actions container when there are no actions", async () => {
    const el = await mount({ label: "turn" });
    expect(el.shadowRoot!.querySelector(".actions")).toBeNull();
  });
});
