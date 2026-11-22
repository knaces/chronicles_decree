// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { beginCapture, clearCaptures, recordCapture } from "../../state/capture";
import "./debug-capture";
import type { DebugCapture } from "./debug-capture";

afterEach(() => {
  clearCaptures();
  document.body.innerHTML = "";
});

async function mount() {
  const el = document.createElement("debug-capture") as DebugCapture;
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

describe("debug capture panel", () => {
  it("shows the request, stream text, and timeline for the newest job", async () => {
    const key = beginCapture({
      chatId: 4,
      kind: "reply",
      path: "/chats/4/reply",
      request: { text: "hello", request_id: "r1" },
    });
    recordCapture(key, "start", {}, 0);
    recordCapture(key, "delta", { text: "Hi there" }, 0);
    recordCapture(key, "done", { text: "Hi there" }, 0);

    const el = await mount();
    const text = el.shadowRoot!.textContent ?? "";
    expect(text).toContain("reply");
    expect(text).toContain("hello");
    expect(text).toContain("Hi there");
    expect(text).toContain("start");
    expect(text).toContain("chat #4");
  });

  it("shows an empty state before any job", async () => {
    const el = await mount();
    expect(el.shadowRoot!.textContent).toContain("No generation captured yet");
  });

  it("switches the selected job", async () => {
    const first = beginCapture({ chatId: 1, kind: "reply", path: "/one", request: { text: "one" } });
    recordCapture(first, "start", {}, 0);
    const second = beginCapture({ chatId: 2, kind: "continue", path: "/two", request: { text: "two" } });
    recordCapture(second, "start", {}, 0);

    const el = await mount();
    // Newest job is selected by default.
    expect(el.shadowRoot!.textContent).toContain("two");
    const rows = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>(".job")];
    expect(rows).toHaveLength(2);
    rows[1].click();
    await el.updateComplete;
    expect(el.shadowRoot!.textContent).toContain("one");
  });
});
