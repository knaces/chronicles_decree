import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthStatus } from "../api/types";

const mocks = vi.hoisted(() => ({
  status: { mode: "multi", setup_required: false, authenticated: false } as AuthStatus,
  load: vi.fn(),
  login: vi.fn(),
  setup: vi.fn(),
  logout: vi.fn(),
  validateInvite: vi.fn(),
  acceptInvite: vi.fn(),
}));

vi.mock("./auth", () => ({
  auth: {
    get status() {
      return mocks.status;
    },
    load: mocks.load,
    login: mocks.login,
    setup: mocks.setup,
    logout: mocks.logout,
    validateInvite: mocks.validateInvite,
    acceptInvite: mocks.acceptInvite,
  },
}));

import { AuthGate } from "./auth-gate";

describe("auth gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.status = { mode: "multi", setup_required: false, authenticated: false };
  });

  it("loads the session and routes once authenticated", async () => {
    const routed = vi.fn(async () => {});
    const status = { mode: "multi", setup_required: false, authenticated: true } as AuthStatus;
    mocks.status = status;
    mocks.load.mockResolvedValue(status);

    const gate = new AuthGate(() => {}, routed);
    await gate.init();

    expect(gate.status).toBe(status);
    expect(gate.ready).toBe(true);
    expect(routed).toHaveBeenCalledTimes(1);
  });

  it("validates a pending invite without routing a logged-out visitor", async () => {
    mocks.load.mockResolvedValue({ mode: "multi", setup_required: false, authenticated: false });
    mocks.validateInvite.mockResolvedValue({ username: "mira", role: "user", expires_at: 1 });
    const routed = vi.fn(async () => {});

    const gate = new AuthGate(() => {}, routed, "tok");
    await gate.init();

    expect(mocks.validateInvite).toHaveBeenCalledWith("tok");
    expect(gate.invite?.username).toBe("mira");
    expect(routed).not.toHaveBeenCalled();
  });

  it("surfaces login failures and clears the busy flag", async () => {
    mocks.login.mockRejectedValue(new Error("bad credentials"));
    const gate = new AuthGate(() => {}, async () => {});

    await gate.login("mira", "nope");
    expect(gate.error).toBe("bad credentials");
    expect(gate.busy).toBe(false);
  });

  it("reflects the controller status after login", async () => {
    const next = { mode: "multi", setup_required: false, authenticated: true } as AuthStatus;
    mocks.login.mockImplementation(async () => {
      mocks.status = next;
    });
    const routed = vi.fn(async () => {});
    const gate = new AuthGate(() => {}, routed);

    await gate.login("mira", "secret");
    expect(gate.status).toBe(next);
    expect(routed).toHaveBeenCalledTimes(1);
  });

  it("accepts an invite once and drops the token", async () => {
    mocks.acceptInvite.mockResolvedValue(undefined);
    mocks.status = { mode: "multi", setup_required: false, authenticated: true };
    const routed = vi.fn(async () => {});
    const gate = new AuthGate(() => {}, routed, "tok");

    await gate.acceptInvite("secret");
    expect(mocks.acceptInvite).toHaveBeenCalledWith("tok", "secret");
    expect(gate.invite).toBeNull();
    expect(routed).toHaveBeenCalledTimes(1);

    await gate.acceptInvite("secret");
    expect(mocks.acceptInvite).toHaveBeenCalledTimes(1);
  });

  it("keeps the current status when logout fails", async () => {
    const prior = { mode: "multi", setup_required: false, authenticated: true } as AuthStatus;
    mocks.status = prior;
    mocks.load.mockResolvedValue(prior);
    mocks.logout.mockRejectedValue(new Error("network"));
    const gate = new AuthGate(() => {}, async () => {});

    await gate.init();
    await gate.logout();
    expect(gate.status).toBe(prior);
  });
});
