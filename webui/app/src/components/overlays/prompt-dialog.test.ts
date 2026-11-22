// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { confirmAction, promptText } from "./prompt-dialog";
import "./prompt-dialog";

function dialog(): HTMLElement & { updateComplete: Promise<unknown> } {
  return document.querySelector("prompt-dialog") as HTMLElement & {
    updateComplete: Promise<unknown>;
  };
}

afterEach(() => {
  // Keep the singleton host attached: the module caches it, so detaching it
  // would leave open() resolving into a detached element.
});

describe("prompt dialog accessibility", () => {
  it("creates an upgraded host and resolves a confirmation", async () => {
    const pending = confirmAction("Delete", "Remove it?", true, "Delete");
    const host = dialog();
    expect(host).toBeTruthy();
    // A constructor that sets reflected attributes throws during upgrade;
    // this pins that the shared dialog host stays a real PromptDialog.
    expect(host.constructor.name).toBe("PromptDialog");
    await host.updateComplete;
    const confirm = [...host.shadowRoot!.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Delete",
    );
    expect(confirm).toBeTruthy();
    confirm!.click();
    await expect(pending).resolves.toBe(true);
  });

  it("is a modal dialog and focuses the confirm button", async () => {
    const pending = confirmAction("Delete", "Remove it?", true, "Delete");
    const host = dialog();
    await host.updateComplete;
    const box = host.shadowRoot!.querySelector(".box")!;
    expect(box.getAttribute("role")).toBe("dialog");
    expect(box.getAttribute("aria-modal")).toBe("true");
    expect(box.getAttribute("aria-labelledby")).toBe("prompt-dialog-title");
    const confirm = [...host.shadowRoot!.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Delete",
    );
    expect(host.shadowRoot!.activeElement).toBe(confirm);
    confirm!.click();
    await expect(pending).resolves.toBe(true);
  });

  it("closes on Escape even when nothing was clicked", async () => {
    const pending = confirmAction("Delete", "Remove it?");
    const host = dialog();
    await host.updateComplete;
    const box = host.shadowRoot!.querySelector(".box")!;
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await expect(pending).resolves.toBe(false);
  });

  it("focuses the input for prompts", async () => {
    const pending = promptText("Name", "", "start");
    const host = dialog();
    await host.updateComplete;
    const input = host.shadowRoot!.querySelector("input")!;
    expect(host.shadowRoot!.activeElement).toBe(input);
    input.value = "Mira";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    host.shadowRoot!.querySelector(".actions button:last-child")!.dispatchEvent(new Event("click"));
    await expect(pending).resolves.toBe("Mira");
  });
});
