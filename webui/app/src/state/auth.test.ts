import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../api/client", () => ({
  api: {
    auth: {
      status: vi.fn(),
      setup: vi.fn(async () => ({})),
      login: vi.fn(async () => ({})),
      logout: vi.fn(async () => {}),
    },
  },
}));

import { api } from "../api/client";
import { auth } from "./auth";
import type { AuthStatus } from "../api/types";

const status = (over: Partial<AuthStatus>): AuthStatus => ({
  mode: "single",
  setup_required: false,
  authenticated: false,
  ...over,
});

describe("auth controller", () => {
  beforeEach(() => {
    auth.status = null;
    vi.mocked(api.auth.status).mockReset();
    vi.mocked(api.auth.setup).mockReset();
    vi.mocked(api.auth.login).mockReset();
    vi.mocked(api.auth.logout).mockReset();
  });

  it("loads and derives login/setup/admin state", async () => {
    vi.mocked(api.auth.status).mockResolvedValueOnce(status({ setup_required: true }));
    await auth.load();
    expect(auth.needsSetup).toBe(true);
    expect(auth.needsLogin).toBe(false);

    vi.mocked(api.auth.status).mockResolvedValueOnce(status({
      authenticated: true,
      user: { id: 1, username: "admin", role: "admin", password_set: true, created_at: 0 },
    }));
    await auth.load();
    expect(auth.needsLogin).toBe(false);
    expect(auth.isAdmin).toBe(true);
  });

  it("logs in and out through the controller", async () => {
    vi.mocked(api.auth.login).mockResolvedValueOnce({
      user: { id: 2, username: "bob", role: "user", password_set: true, created_at: 0 },
    });
    vi.mocked(api.auth.status)
      .mockResolvedValueOnce(status({ authenticated: true, mode: "multi" }))
      .mockResolvedValueOnce(status({ mode: "multi" }));
    await auth.login("bob", "password123");
    expect(api.auth.login).toHaveBeenCalledWith("bob", "password123");
    expect(auth.needsLogin).toBe(false);

    await auth.logout();
    expect(api.auth.logout).toHaveBeenCalled();
    expect(auth.needsLogin).toBe(true);
  });
});
