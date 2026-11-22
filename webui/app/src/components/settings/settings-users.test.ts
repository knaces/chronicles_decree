import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const users = vi.hoisted(() => [
  { id: 1, username: "admin", role: "admin", password_set: true, created_at: 0 },
  { id: 2, username: "bob", role: "user", password_set: true, created_at: 0 },
]);

vi.mock("../../api/client", () => ({
  api: {
    users: {
      list: vi.fn(async () => ({ users })),
      create: vi.fn(),
      remove: vi.fn(),
      setRole: vi.fn(),
      resetPassword: vi.fn(),
    },
  },
}));

vi.mock("../../state/auth", () => ({
  auth: { isAdmin: true, user: { id: 1, username: "admin", role: "admin", password_set: true } },
}));

import "./settings-users";

async function mount() {
  const el = document.createElement("settings-users") as HTMLElement & { updateComplete: Promise<unknown> };
  document.body.appendChild(el);
  await el.updateComplete;
  await vi.waitFor(() => {
    if (!el.shadowRoot?.textContent?.includes("bob")) throw new Error("not loaded");
  });
  return el;
}

beforeEach(() => {
  document.body.innerHTML = "";
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("user management", () => {
  it("shows the last-admin badge and protects last-admin actions", async () => {
    const el = await mount();
    const root = el.shadowRoot!;
    expect(root.textContent).toContain("last admin");
    const rows = [...root.querySelectorAll(".row")];
    const primaryRow = rows.find((row) => row.textContent?.includes("last admin"));
    expect(primaryRow).toBeTruthy();
    const buttons = [...(primaryRow?.querySelectorAll("button") ?? [])];
    const deleteButton = buttons.find((b) => b.textContent?.trim() === "delete");
    expect(deleteButton?.disabled).toBe(true);
    const roleSelect = primaryRow?.querySelector("select") as HTMLSelectElement | null;
    expect(roleSelect?.disabled).toBe(true);
  });
});
