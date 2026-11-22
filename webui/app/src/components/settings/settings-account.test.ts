// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiMock = vi.hoisted(() => ({
  account: {
    sessions: vi.fn(),
    changePassword: vi.fn(),
    revokeSession: vi.fn(),
    revokeOtherSessions: vi.fn(),
  },
}));
const authMock = vi.hoisted(() => ({
  load: vi.fn(),
  status: null as unknown,
}));

vi.mock("../../api/client", () => ({ api: apiMock }));
vi.mock("../../state/auth", () => ({ auth: authMock }));
vi.mock("../overlays/prompt-dialog", () => ({ confirmAction: vi.fn(async () => true) }));

import "./settings-account";
import type { SettingsAccount } from "./settings-account";

async function mount() {
  const el = document.createElement("settings-account") as SettingsAccount;
  document.body.appendChild(el);
  await el.updateComplete;
  await vi.waitFor(() => {
    if (!el.shadowRoot?.textContent?.includes("Active sessions")) throw new Error("not loaded");
  });
  return el;
}

beforeEach(() => {
  authMock.load.mockReset();
  authMock.status = {
    mode: "single",
    setup_required: false,
    authenticated: true,
    autologin: true,
    user: { id: 1, username: "local", role: "admin", password_set: false, created_at: 0 },
  };
  authMock.load.mockResolvedValue(authMock.status);
  apiMock.account.sessions.mockReset();
  apiMock.account.sessions.mockResolvedValue({ sessions: [] });
  apiMock.account.changePassword.mockReset();
  apiMock.account.changePassword.mockResolvedValue(undefined);
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("account settings", () => {
  it("shows autologin and sets a first password", async () => {
    const el = await mount();
    const root = el.shadowRoot!;
    expect(root.textContent).toContain("No password is set");
    const password = root.querySelector('input[type="password"]') as HTMLInputElement;
    password.value = "password123";
    password.dispatchEvent(new Event("input", { bubbles: true }));
    const button = [...root.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("set password"),
    ) as HTMLButtonElement;
    button.click();
    await vi.waitFor(() => {
      if (!apiMock.account.changePassword.mock.calls.length) throw new Error("not called");
    });
    expect(apiMock.account.changePassword).toHaveBeenCalledWith(
      expect.objectContaining({ new_password: "password123" }),
    );
  });

  it("lists sessions and marks the current one", async () => {
    apiMock.account.sessions.mockResolvedValue({
      sessions: [
        { id: "a", created_at: 0, last_seen_at: 0, current: true },
        { id: "b", created_at: 0, last_seen_at: 0, current: false },
      ],
    });
    const el = await mount();
    expect(el.shadowRoot?.textContent).toContain("current");
  });
});
