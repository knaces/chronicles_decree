// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

const storeMock = vi.hoisted(() => ({
  activeChatId: 3 as number | null,
  generation: { streaming: false, buffer: "", error: "" },
  queue: [] as unknown[],
  partyJobs: {} as Record<number, unknown>,
  drafts: {} as Record<string, unknown>,
  networkOnline: true,
  connectionChecks: true,
  serverHealth: "ok",
  apiHealthChecking: false,
  apiHealth: { ok: true, latency_ms: 12 } as unknown,
  chatInfo: { connection_id: 2 } as unknown,
  compressorStatus: "off",
  compressorBacklog: 0,
  context: null as unknown,
  subscribe: vi.fn(() => () => {}),
}));

vi.mock("../../state/store", () => ({ store: storeMock }));
vi.mock("../../state/context", () => ({ meterText: () => "ctx 10% (4k/40k)" }));

import "./status-bar";
import type { StatusBar } from "./status-bar";

async function mount(): Promise<StatusBar> {
  const el = document.createElement("status-bar") as StatusBar;
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("status bar", () => {
  it("renders one metric per line", async () => {
    const el = await mount();
    const root = el.shadowRoot!;
    const lines = [...root.querySelectorAll(".line")].map((line) => line.textContent?.trim() ?? "");
    expect(lines[0]).toBe("chat 3");
    expect(lines[1]).toBe("idle");
    expect(lines).toContain("net: online");
    expect(lines).toContain("server: ok");
    expect(lines).toContain("api: ok 12ms");
    expect(lines).toContain("compress: off");
    expect(lines.some((line) => line.includes("net: online ·"))).toBe(false);
    expect(root.querySelector(".ctx")?.textContent).toContain("ctx 10%");
  });

  it("reflects live state changes", async () => {
    const el = await mount();
    storeMock.generation = { streaming: true, buffer: "partial", error: "" };
    storeMock.queue = [{ state: "pending" }];
    storeMock.networkOnline = false;
    const anyEl = el as unknown as { sync: () => void };
    anyEl.sync();
    await el.updateComplete;
    const lines = [...el.shadowRoot!.querySelectorAll(".line")].map((line) => line.textContent?.trim() ?? "");
    expect(lines).toContain("streaming");
    expect(lines).toContain("1 queued");
    expect(lines).toContain("net: offline");
  });
});
