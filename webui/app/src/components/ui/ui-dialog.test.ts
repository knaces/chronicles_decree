// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { UiDialog } from "./ui-dialog";
import "./ui-dialog";

function mount(options: { heading?: string; open?: boolean; size?: number } = {}): UiDialog {
  const el = document.createElement("ui-dialog") as UiDialog;
  el.heading = options.heading ?? "Test dialog";
  el.open = options.open ?? true;
  el.innerHTML = `<label>Body <input id="field" /></label>
    <button slot="footer" id="ok">OK</button>`;
  document.body.appendChild(el);
  return el;
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("ui-dialog", () => {
  it("renders an accessible modal with heading and slots", async () => {
    const el = mount();
    await el.updateComplete;
    const dialog = el.shadowRoot!.querySelector(".dialog")!;
    expect(dialog.getAttribute("role")).toBe("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(el.shadowRoot!.querySelector("h2")!.textContent).toBe("Test dialog");
    expect((dialog.getAttribute("aria-labelledby") ?? "").length).toBeGreaterThan(0);
    expect(el.querySelector("#field")).not.toBeNull();
    expect(el.querySelector("#ok")).not.toBeNull();
  });

  it("requests close from the button, Escape, and optionally the backdrop", async () => {
    const el = mount();
    await el.updateComplete;
    const reasons: string[] = [];
    el.addEventListener("dialog-close", (e) =>
      reasons.push((e as CustomEvent<{ reason: string }>).detail.reason),
    );
    (el.shadowRoot!.querySelector(".close") as HTMLButtonElement).click();
    el.shadowRoot!.querySelector(".dialog")!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }),
    );
    (el.shadowRoot!.querySelector(".backdrop") as HTMLElement).click();
    expect(reasons).toEqual(["button", "escape"]);

    el.closeOnBackdrop = true;
    await el.updateComplete;
    (el.shadowRoot!.querySelector(".backdrop") as HTMLElement).click();
    expect(reasons).toEqual(["button", "escape", "backdrop"]);
  });

  it("can describe the body and omit the close button", async () => {
    const el = mount();
    el.description = "Remove it?";
    el.noClose = true;
    await el.updateComplete;
    const dialog = el.shadowRoot!.querySelector(".dialog")!;
    expect(dialog.getAttribute("aria-describedby")).toBeTruthy();
    expect(el.shadowRoot!.querySelector(".description")!.textContent).toBe("Remove it?");
    expect(el.shadowRoot!.querySelector(".close")).toBeNull();
  });

  it("does not close while busy", async () => {
    const el = mount();
    el.busy = true;
    await el.updateComplete;
    let closed = 0;
    el.addEventListener("dialog-close", () => closed++);
    (el.shadowRoot!.querySelector(".close") as HTMLButtonElement).click();
    expect(closed).toBe(0);
  });

  it("restores focus to the opener after closing", async () => {
    const opener = document.createElement("button");
    opener.textContent = "open";
    document.body.appendChild(opener);
    opener.focus();
    const el = mount();
    await el.updateComplete;
    await el.updateComplete;
    el.open = false;
    await el.updateComplete;
    expect(document.activeElement).toBe(opener);
  });
});
