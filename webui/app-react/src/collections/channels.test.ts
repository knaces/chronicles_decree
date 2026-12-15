// Channel factories (ui-collections-guided.md 5.2, 7.1): token passthrough,
// overwrite/token-"" unconditional writes, 409 propagation, validation, and the
// token read. The controller above these factories owns dirty state; these
// tests pin only the writer contract.

import { describe, expect, it } from "vitest";
import { ApiError } from "../api/http";
import type { DraftToken } from "../editor/draft-store";
import {
  commandChannel,
  createChannel,
  entityChannel,
  tokenOf,
} from "./channels";

interface WriteCall<T> {
  next: T;
  token: DraftToken;
  overwrite: boolean;
}

describe("tokenOf", () => {
  it("prefers the envelope token, then the row updated_at", () => {
    expect(tokenOf({ updated_at_token: "env", updated_at: 7 })).toBe("env");
    expect(tokenOf({ updated_at: 7 })).toBe("7");
    expect(tokenOf({ updated_at: "" })).toBe("");
    expect(tokenOf({})).toBe("");
    expect(tokenOf(null)).toBe("");
  });
});

describe("entityChannel", () => {
  it("passes the loaded token through to the writer", async () => {
    const writes: WriteCall<{ text: string }>[] = [];
    const channel = entityChannel<{ text: string }>({
      id: "qr#alpha",
      load: async () => ({ value: { text: "hi" }, token: "rev-1" }),
      write: async (next, token, opts) => {
        writes.push({ next, token, overwrite: opts.overwrite });
        return { value: next, token: "rev-2" };
      },
    });

    const loaded = await channel.load();
    expect(loaded.token).toBe("rev-1");
    const echo = await channel.writer(loaded.value, loaded.token, { overwrite: false });
    expect(writes[0]).toEqual({ next: { text: "hi" }, token: "rev-1", overwrite: false });
    expect(echo.token).toBe("rev-2");
  });

  it("sends no token on overwrite and never fabricates a conflict for token ''", async () => {
    const writes: WriteCall<{ text: string }>[] = [];
    const channel = entityChannel<{ text: string }>({
      id: "qr#alpha",
      load: async () => ({ value: { text: "hi" }, token: "" }),
      write: async (next, token, opts) => {
        writes.push({ next, token, overwrite: opts.overwrite });
        return { value: next, token: "" };
      },
    });

    const loaded = await channel.load();
    expect(loaded.token).toBe("");
    await channel.writer(loaded.value, loaded.token, { overwrite: false });
    await channel.writer({ text: "other" }, "rev-9", { overwrite: true });

    expect(writes[0]).toEqual({ next: { text: "hi" }, token: "", overwrite: false });
    expect(writes[1]).toEqual({ next: { text: "other" }, token: "", overwrite: true });
  });

  it("lets a 409 reach the controller untouched", async () => {
    const conflict = new ApiError(409, "changed", "conflict", { updated_at: "x" });
    const channel = entityChannel<{ text: string }>({
      id: "qr#alpha",
      load: async () => ({ value: { text: "hi" }, token: "rev-1" }),
      write: async () => {
        throw conflict;
      },
    });

    await expect(channel.writer({ text: "hi" }, "rev-1", { overwrite: false })).rejects.toBe(
      conflict,
    );
  });

  it("exposes validation errors the controller treats as write-blocking", async () => {
    const write = async (next: { text: string }) => ({ value: next, token: "" });
    const channel = entityChannel<{ text: string }>({
      id: "qr#alpha",
      load: async () => ({ value: { text: "" }, token: "" }),
      write,
      validate: (next) => (next.text.trim() === "" ? { text: "Text is required" } : null),
    });

    expect(channel.validate?.({ text: "" })).toEqual({ text: "Text is required" });
    expect(channel.validate?.({ text: "ok" })).toBeNull();
  });
});

describe("createChannel", () => {
  it("loads blank with token '' and keeps the create write unconditional", async () => {
    const writes: Array<{ text: string }> = [];
    const channel = createChannel<{ text: string }>({
      id: "universe#new",
      empty: { text: "" },
      write: async (next) => {
        writes.push(next);
        return { value: next, token: "server-token" };
      },
    });

    const loaded = await channel.load();
    expect(loaded).toEqual({ value: { text: "" }, token: "" });
    const echo = await channel.writer({ text: "Mira" }, "", { overwrite: false });
    expect(writes).toEqual([{ text: "Mira" }]);
    expect(echo.token).toBe("");
  });
});

describe("commandChannel", () => {
  it("exposes a tiny running handle and joins a second call", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let runs = 0;
    const handle = commandChannel({
      id: "connection#copy",
      run: async () => {
        runs += 1;
        await gate;
      },
    });

    const first = handle.execute();
    expect(handle.running).toBe(true);
    await handle.execute();
    expect(runs).toBe(1);
    release();
    await first;
    expect(handle.running).toBe(false);
  });
});
