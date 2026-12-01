// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import "./debug-terminal";
import type { DebugTerminal } from "./debug-terminal";
import { clearLog, logLine, setLogVerbose } from "../../state/log";

async function mount(): Promise<DebugTerminal> {
  const el = document.createElement("debug-terminal") as DebugTerminal;
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

function text(el: DebugTerminal): string {
  return el.shadowRoot!.querySelector(".body")?.textContent ?? "";
}

function pick(el: DebugTerminal, index: number, value: string): void {
  const select = el.shadowRoot!.querySelectorAll<HTMLSelectElement>("select")[index];
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

function pickSource(el: DebugTerminal, value: string): void {
  const picker = el.shadowRoot!.querySelector("ui-picker")!;
  picker.dispatchEvent(
    new CustomEvent("change", { detail: { key: value }, bubbles: true, composed: true }),
  );
}

beforeEach(() => {
  clearLog();
  setLogVerbose(false);
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("debug terminal", () => {
  it("shows an empty hint before any activity", async () => {
    const el = await mount();
    expect(text(el)).toContain("No activity yet");
  });

  it("renders logged lines with source and level classes", async () => {
    const el = await mount();
    logLine("info", "http", "GET /chats → 200 4ms");
    logLine("error", "sse", "job 9 error: boom");
    await el.updateComplete;
    expect(text(el)).toContain("GET /chats → 200 4ms");
    const lines = el.shadowRoot!.querySelectorAll(".body .line");
    expect(lines).toHaveLength(2);
    expect(lines[1].classList.contains("error")).toBe(true);
  });

  it("filters by level and source", async () => {
    const el = await mount();
    logLine("info", "http", "list chats");
    logLine("warn", "sse", "throttled");
    await el.updateComplete;

    pick(el, 0, "warn");
    await el.updateComplete;
    expect(text(el)).toContain("throttled");
    expect(text(el)).not.toContain("list chats");

    pick(el, 0, "all");
    pickSource(el, "http");
    await el.updateComplete;
    expect(text(el)).toContain("list chats");
    expect(text(el)).not.toContain("throttled");
  });

  it("only records debug lines when verbose is enabled", async () => {
    const el = await mount();
    const verbose = el.shadowRoot!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(verbose.checked).toBe(false);

    logLine("debug", "sse", "delta +12 chars");
    await el.updateComplete;
    expect(text(el)).not.toContain("delta +12");

    verbose.checked = true;
    verbose.dispatchEvent(new Event("change", { bubbles: true }));
    logLine("debug", "sse", "delta +12 chars");
    await el.updateComplete;
    expect(text(el)).toContain("delta +12");
  });
});
