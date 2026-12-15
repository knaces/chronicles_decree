// The one conditional P4A channel (ui-editor-shell.md 9.2.3/9.2.4, A-17).
// Loads the `theme/active` row at its integer revision, writes through
// `putThemeEnvelope`, mirrors the row back, and lets a 409 reach the controller.

import { describe, expect, it, vi } from "vitest";
import type { Row, UIStateClient } from "../../host/ui-state-client";
import { UiStateConflictError, UiStateTooLargeError } from "../../host/ui-state-client";
import type { RowStore } from "../../host/ui-state-row";
import { normalizeConflict } from "../../editor/conflict";
import { fakeRowStore } from "../../test/rows";
import { createThemeEnvelope } from "../../design/ui-config";
import type { ThemeEnvelope } from "../../design/ui-config";
import { createThemeChannel } from "./theme";

function row(value: unknown, revision: number): Row {
  return {
    namespace: "theme",
    key: "active",
    scope: "ui",
    revision,
    schemaVersion: 1,
    updatedAt: 1,
    bytes: 1,
    value,
  };
}

function clientDouble(get: ReturnType<typeof vi.fn>, put: ReturnType<typeof vi.fn>) {
  return { get, put } as unknown as UIStateClient;
}

const ENVELOPE: ThemeEnvelope = {
  activeId: "default",
  themes: [
    {
      id: "default",
      name: "Default",
      config: {
        ...createThemeEnvelope().themes[0].config,
        customCss: ".a{color:red;}",
      },
    },
  ],
};

describe("createThemeChannel", () => {
  it("loads at the row revision and returns the normalized envelope", async () => {
    const get = vi.fn(async () => row({ activeId: "x", themes: [] }, 7));
    const channel = createThemeChannel({
      client: clientDouble(get, vi.fn()),
      store: fakeRowStore({ namespace: "theme", key: "active" }, undefined),
    });

    const loaded = await channel.load();
    expect(get).toHaveBeenCalledWith("theme", "active");
    expect(loaded.token).toBe("7");
    // An unknown active id falls back to the shipped envelope, never a crash.
    expect(loaded.value.themes.length).toBe(1);
  });

  it("falls back to the rehydrated store row when the server has none", async () => {
    const store = fakeRowStore(
      { namespace: "theme", key: "active" },
      ENVELOPE,
      { revision: 3 },
    );
    const channel = createThemeChannel({
      client: clientDouble(vi.fn(async () => undefined), vi.fn()),
      store,
    });
    const loaded = await channel.load();
    expect(loaded.token).toBe("3");
    expect(loaded.value.themes[0].config.customCss).toBe(".a{color:red;}");
  });

  it("writes against the loaded revision and mirrors the server row", async () => {
    const put = vi.fn(async () => row(ENVELOPE, 8));
    const applyRemote = vi.fn();
    const store = {
      address: { namespace: "theme", key: "active", scope: "ui" },
      getState: () => ({
        value: ENVELOPE,
        revision: 7,
        schemaVersion: 1,
        pending: false,
        status: "idle" as const,
      }),
      subscribe: () => () => {},
      rehydrate: () => {},
      applyRemote,
      set: vi.fn(),
      patch: vi.fn(),
      flush: vi.fn(async () => {}),
      destroy: () => {},
    } as unknown as RowStore;
    const channel = createThemeChannel({
      client: clientDouble(vi.fn(async () => row(ENVELOPE, 7)), put),
      store,
    });

    const echo = await channel.writer(ENVELOPE, "7", { overwrite: false });
    expect(put).toHaveBeenCalledWith("theme", "active", {
      revision: 7,
      value: ENVELOPE,
      overwrite: false,
    });
    expect(echo.token).toBe("8");
    expect(applyRemote).toHaveBeenCalledTimes(1);
  });

  it("propagates a 409 unchanged so the controller can offer Reload/Overwrite", async () => {
    const conflict = new UiStateConflictError("changed", row(ENVELOPE, 9));
    const put = vi.fn(async () => {
      throw conflict;
    });
    const channel = createThemeChannel({
      client: clientDouble(vi.fn(async () => row(ENVELOPE, 7)), put),
      store: fakeRowStore({ namespace: "theme", key: "active" }, ENVELOPE),
    });

    await expect(channel.writer(ENVELOPE, "7", { overwrite: false })).rejects.toBe(
      conflict,
    );
    expect(normalizeConflict("appearance", conflict)).toMatchObject({
      channelId: "appearance",
      currentToken: "9",
    });
  });

  it("halves the custom CSS once when the row is too large", async () => {
    const put = vi
      .fn()
      .mockRejectedValueOnce(new UiStateTooLargeError("too large", 10, 5))
      .mockResolvedValueOnce(row(ENVELOPE, 8));
    const channel = createThemeChannel({
      client: clientDouble(vi.fn(async () => row(ENVELOPE, 7)), put),
      store: fakeRowStore({ namespace: "theme", key: "active" }, ENVELOPE),
    });

    await channel.writer(ENVELOPE, "7", { overwrite: false });
    expect(put).toHaveBeenCalledTimes(2);
    const second = put.mock.calls[1][2] as { value: ThemeEnvelope };
    expect(second.value.themes[0].config.customCss.length).toBeLessThan(
      ENVELOPE.themes[0].config.customCss.length,
    );
    expect(second.value.themes[0].config.customCss).toBe(".a{colo");
  });
});
