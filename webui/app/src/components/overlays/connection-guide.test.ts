// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import "./connection-guide";
import type { ConnectionGuide } from "./connection-guide";

function mount(need: "chat" | "image", reason: "missing" | "unselected") {
  const el = document.createElement("connection-guide") as ConnectionGuide;
  el.need = need;
  el.reason = reason;
  document.body.appendChild(el);
  return el;
}

beforeEach(() => {
  document.body.innerHTML = "";
});

afterEach(() => {
  document.body.innerHTML = "";
});

function guideHeading(el: ConnectionGuide): string {
  const dialog = el.shadowRoot!.querySelector("ui-dialog") as
    | (HTMLElement & { heading: string })
    | null;
  return dialog?.heading ?? "";
}

describe("connection guide", () => {
  it("tells the user to create a missing chat connection", async () => {
    const el = mount("chat", "missing");
    await el.updateComplete;
    expect(guideHeading(el)).toBe("No chat connection yet");
    const text = el.shadowRoot!.textContent ?? "";
    expect(text).toContain("Settings → Connections");
    expect(text).toContain("Add an API account");

    const events: unknown[] = [];
    el.addEventListener("open-settings", (e) => events.push((e as CustomEvent).detail));
    const button = [...el.shadowRoot!.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("open settings"),
    );
    button?.click();
    expect(events).toEqual([{ tab: "connections" }]);
  });

  it("routes an unselected image connection to Chat Settings → Images", async () => {
    const el = mount("image", "unselected");
    await el.updateComplete;
    expect(guideHeading(el)).toBe("No image connection selected");
    const text = el.shadowRoot!.textContent ?? "";
    expect(text).toContain("Chat Settings → Images");

    const events: unknown[] = [];
    el.addEventListener("open-chat-settings", (e) => events.push((e as CustomEvent).detail));
    const button = [...el.shadowRoot!.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("image settings"),
    );
    button?.click();
    expect(events).toEqual([{ tab: "images" }]);
  });
});
