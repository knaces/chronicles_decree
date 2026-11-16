import { describe, expect, it } from "vitest";
import { confirmAction } from "./prompt-dialog";
import "./prompt-dialog";

describe("prompt dialog", () => {
  it("creates an upgraded host and resolves a confirmation", async () => {
    const pending = confirmAction("Delete", "Remove it?", true, "Delete");
    const dialog = document.querySelector("prompt-dialog") as (HTMLElement & {
      updateComplete: Promise<unknown>;
    }) | null;
    expect(dialog).toBeTruthy();
    // A constructor that sets reflected attributes throws during upgrade;
    // this pins that the shared dialog host stays a real PromptDialog.
    expect(dialog!.constructor.name).toBe("PromptDialog");
    await dialog!.updateComplete;
    const buttons = [...(dialog!.shadowRoot?.querySelectorAll("button") ?? [])];
    const confirm = buttons.find((button) => button.textContent?.trim() === "Delete");
    expect(confirm).toBeTruthy();
    confirm!.click();
    await expect(pending).resolves.toBe(true);
  });
});
