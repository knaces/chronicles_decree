// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

const apiMock = vi.hoisted(() => ({
  user: { get: vi.fn() },
  chats: { previewPayload: vi.fn() },
  connections: { health: vi.fn() },
}));

vi.mock("../../api/client", () => ({ api: apiMock }));
vi.mock("../../state/store", () => ({
  store: {
    chatInfo: null,
    apiHealth: null,
    apiHealthChecking: false,
    serverHealth: "ok",
    networkOnline: true,
    lastKeepalive: 0,
    activeChatId: 4,
    subscribe: vi.fn(() => () => {}),
  },
}));
vi.mock("../../state/toast", () => ({ toast: vi.fn() }));

import "./settings-debug";
import type { SettingsDebug } from "./settings-debug";

async function mount(): Promise<SettingsDebug> {
  apiMock.user.get.mockResolvedValue({ config: {} });
  const el = document.createElement("settings-debug") as SettingsDebug;
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

function button(el: SettingsDebug, label: string): HTMLButtonElement {
  const found = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent?.trim() === label,
  );
  if (!found) throw new Error(`button ${label} not found`);
  return found;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("settings debug", () => {
  it("offers both popout targets and tags the terminal one", async () => {
    const el = await mount();
    const events: Array<{ tab?: string } | undefined> = [];
    el.addEventListener("open-debug-window", (e) => events.push((e as CustomEvent).detail));

    button(el, "pop out debug").click();
    button(el, "pop out terminal").click();

    expect(events).toEqual([null, { tab: "terminal" }]);
  });

  it("hides the popout row when the screen is already standalone", async () => {
    const el = await mount();
    el.standalone = true;
    await el.updateComplete;
    const labels = [...el.shadowRoot!.querySelectorAll("button")].map((b) => b.textContent?.trim());
    expect(labels).not.toContain("pop out debug");
  });
});
