// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { confirmAction, promptText, type PromptDialog } from "./prompt-dialog";
import "./prompt-dialog";
import type { UiDialog } from "../ui/ui-dialog";

function dialog(): PromptDialog {
  return document.querySelector("prompt-dialog") as PromptDialog;
}

async function opened(): Promise<{ host: PromptDialog; modal: UiDialog }> {
  const host = dialog();
  await host.updateComplete;
  const modal = host.shadowRoot!.querySelector("ui-dialog") as UiDialog;
  await modal.updateComplete;
  await Promise.resolve();
  return { host, modal };
}

function button(host: PromptDialog, label: string): HTMLButtonElement {
  const found = [...host.shadowRoot!.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  if (!found) throw new Error(`button not found: ${label}`);
  return found;
}

afterEach(() => {
  // Keep the singleton host attached: the module caches it, so detaching it
  // would leave open() resolving into a detached element.
});

describe("prompt dialog accessibility", () => {
  it("creates an upgraded host and resolves a confirmation", async () => {
    const pending = confirmAction("Delete", "Remove it?", true, "Delete");
    const { host } = await opened();

    // A constructor that sets reflected attributes throws during upgrade;
    // this pins that the shared dialog host stays a real PromptDialog.
    expect(host.constructor.name).toBe("PromptDialog");
    button(host, "Delete").click();
    await expect(pending).resolves.toBe(true);
  });

  it("uses the shared modal shell and focuses the confirm button", async () => {
    const pending = confirmAction("Delete", "Remove it?", true, "Delete");
    const { host, modal } = await opened();
    const section = modal.shadowRoot!.querySelector(".dialog")!;

    expect(section.getAttribute("role")).toBe("dialog");
    expect(section.getAttribute("aria-modal")).toBe("true");
    expect(section.getAttribute("aria-labelledby")).toBeTruthy();
    expect(section.getAttribute("aria-describedby")).toBeTruthy();
    expect(modal.shadowRoot!.querySelector(".description")!.textContent).toBe("Remove it?");
    expect(modal.shadowRoot!.querySelector("h2")!.textContent).toBe("Delete");
    expect(modal.shadowRoot!.querySelector(".close")).toBeNull();
    expect(host.shadowRoot!.activeElement).toBe(button(host, "Delete"));

    button(host, "Delete").click();
    await expect(pending).resolves.toBe(true);
  });

  it("closes on Escape from a slotted footer control", async () => {
    const pending = confirmAction("Delete", "Remove it?");
    const { host } = await opened();
    button(host, "Confirm").dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }),
    );
    await expect(pending).resolves.toBe(false);
  });

  it("focuses the input for prompts and submits on Enter", async () => {
    const pending = promptText("Name", "", "start");
    const { host } = await opened();
    const input = host.shadowRoot!.querySelector("input")!;
    expect(host.shadowRoot!.activeElement).toBe(input);

    input.value = "Mira";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, composed: true }),
    );
    await expect(pending).resolves.toBe("Mira");
  });

  it("restores focus to the opener after closing", async () => {
    const opener = document.createElement("button");
    opener.textContent = "open";
    document.body.appendChild(opener);
    opener.focus();

    const pending = promptText("Name");
    const { host } = await opened();
    button(host, "Save").click();
    await expect(pending).resolves.toBe("");
    await host.updateComplete;
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
});
