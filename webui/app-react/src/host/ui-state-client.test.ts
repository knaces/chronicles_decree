import { afterEach, describe, expect, it, vi } from "vitest";
import {
  UIStateClient,
  UiStateConflictError,
  UiStateTooLargeError,
  deepEqual,
  mergePatch,
} from "./ui-state-client";
import type { FetchLike, Row, RowAddress, WriteSink } from "./ui-state-client";

const LIMITS = { rowsPerUI: 65536, bytesPerUI: 8 << 20, bytesPerProfile: 64 << 20 };

const ADDRESS: RowAddress = { namespace: "prefs", key: "safeMode", scope: "ui" };

function makeRow(value: unknown, revision: number, address: RowAddress = ADDRESS): Row {
  return {
    namespace: address.namespace,
    key: address.key,
    scope: address.scope,
    revision,
    schemaVersion: 1,
    updatedAt: 100 + revision,
    bytes: 2,
    value,
  };
}

interface Call {
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: Record<string, unknown>;
  init?: Record<string, unknown>;
}

interface Reply {
  status: number;
  body?: unknown;
}

type Handler = (call: Call) => Reply | Promise<Reply>;

function recorder(handler: Handler): { calls: Call[]; fetchFn: FetchLike } {
  const calls: Call[] = [];
  const fetchFn: FetchLike = async (url, init) => {
    const call: Call = {
      method: init?.method ?? "GET",
      url,
      headers: init?.headers,
      body: init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : undefined,
      init: init as Record<string, unknown> | undefined,
    };
    calls.push(call);
    const reply = await handler(call);
    return { ok: reply.status >= 200 && reply.status < 300, status: reply.status, json: async () => reply.body };
  };
  return { calls, fetchFn };
}

function makeSink() {
  const saved: Row[] = [];
  const conflict: UiStateConflictError[] = [];
  const limit: Error[] = [];
  const tooLarge: UiStateTooLargeError[] = [];
  const stale: Error[] = [];
  const sink: WriteSink = {
    saved: (row) => saved.push(row),
    conflict: (error) => conflict.push(error),
    limit: (error) => limit.push(error),
    tooLarge: (error) => tooLarge.push(error),
    stale: (error) => stale.push(error),
  };
  return { sink, saved, conflict, limit, tooLarge, stale };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("queue", () => {
  it("coalesces writes inside the debounce window into one PUT", async () => {
    vi.useFakeTimers();
    const { calls, fetchFn } = recorder(() => ({ status: 200, body: makeRow({ a: 2 }, 1) }));
    const client = new UIStateClient({ uiId: "react", fetch: fetchFn, debounceMs: 300 });
    const { sink } = makeSink();

    client.queue(ADDRESS, { mode: "value", value: { a: 1 }, revision: 0 }, sink);
    client.queue(ADDRESS, { mode: "value", value: { a: 2 }, revision: 0 }, sink);
    await vi.advanceTimersByTimeAsync(300);
    await client.flush(ADDRESS);

    expect(calls).toHaveLength(1);
    expect(calls[0].body).toMatchObject({ revision: 0, value: { a: 2 } });
    client.dispose();
  });

  it("skips a write the server already holds", async () => {
    const { calls, fetchFn } = recorder(() => ({ status: 200, body: makeRow({ a: 1 }, 1) }));
    const client = new UIStateClient({ uiId: "react", fetch: fetchFn, debounceMs: 0 });
    const { sink, saved } = makeSink();

    client.queue(ADDRESS, { mode: "value", value: { a: 1 }, revision: 0 }, sink);
    await client.flush(ADDRESS);
    client.queue(ADDRESS, { mode: "value", value: { a: 1 }, revision: 1 }, sink);
    await client.flush(ADDRESS);

    expect(calls).toHaveLength(1);
    expect(saved).toHaveLength(2);
    expect(saved[1].revision).toBe(1);
    client.dispose();
  });

  it("keeps one flight per row and sends the newer write afterwards", async () => {
    let release!: (reply: Reply) => void;
    const { calls, fetchFn } = recorder((call) => {
      if (call.body?.value && (call.body.value as { n: number }).n === 1) {
        return new Promise<Reply>((resolve) => {
          release = resolve;
        });
      }
      return { status: 200, body: makeRow(call.body?.value, 1) };
    });
    const client = new UIStateClient({ uiId: "react", fetch: fetchFn, debounceMs: 300 });
    const { sink } = makeSink();

    client.queue(ADDRESS, { mode: "value", value: { n: 1 }, revision: 0 }, sink);
    const first = client.flush(ADDRESS);
    expect(calls).toHaveLength(1);

    client.queue(ADDRESS, { mode: "value", value: { n: 2 }, revision: 0 }, sink);
    expect(calls).toHaveLength(1);

    release({ status: 200, body: makeRow({ n: 1 }, 1) });
    await first;
    await client.flush(ADDRESS);

    expect(calls.map((call) => call.body?.value)).toEqual([{ n: 1 }, { n: 2 }]);
    client.dispose();
  });
});

describe("patch conflicts", () => {
  it("re-reads, re-applies, and retries against the fresh revision", async () => {
    let state = { value: { a: 1, c: 0 }, revision: 2 };
    const { calls, fetchFn } = recorder((call) => {
      if (call.method === "PUT" && call.body?.patch) {
        // Another window wrote c:3 between our read and our patch.
        state = { value: { a: 1, c: 3 }, revision: 3 };
        return {
          status: 409,
          body: { error: "revision conflict", code: "ui_state_conflict", current: makeRow(state.value, 3) },
        };
      }
      if (call.method === "PUT" && call.body?.value) {
        state = {
          value: call.body.value as { a: number; c: number },
          revision: state.revision + 1,
        };
        return { status: 200, body: makeRow(state.value, state.revision) };
      }
      return { status: 400, body: { error: "unexpected", code: "validation" } };
    });
    const client = new UIStateClient({ uiId: "react", fetch: fetchFn, debounceMs: 300 });
    const { sink, saved, stale, conflict } = makeSink();

    client.queue(
      ADDRESS,
      { mode: "patch", patch: { b: 2 }, value: { a: 1, c: 0, b: 2 }, revision: 2 },
      sink,
    );
    await client.flush(ADDRESS);

    expect(conflict).toHaveLength(0);
    expect(stale).toHaveLength(0);
    expect(saved).toHaveLength(1);
    expect(saved[0].value).toEqual({ a: 1, c: 3, b: 2 });
    expect(calls).toHaveLength(2);
    expect(calls[1].body?.revision).toBe(3);
    expect(calls[1].body?.value).toEqual({ a: 1, c: 3, b: 2 });
    client.dispose();
  });

  it("marks the row stale after three failed attempts", async () => {
    let revision = 1;
    const { calls, fetchFn } = recorder(() => {
      revision += 1;
      return {
        status: 409,
        body: { error: "revision conflict", code: "ui_state_conflict", current: makeRow({ a: 1 }, revision) },
      };
    });
    const client = new UIStateClient({ uiId: "react", fetch: fetchFn, debounceMs: 300 });
    const { sink, saved, stale, conflict } = makeSink();

    client.queue(ADDRESS, { mode: "patch", patch: { b: 2 }, value: { a: 1, b: 2 }, revision: 1 }, sink);
    await client.flush(ADDRESS);

    expect(calls).toHaveLength(3);
    expect(saved).toHaveLength(0);
    expect(conflict).toHaveLength(0);
    expect(stale).toHaveLength(1);
    client.dispose();
  });

  it("surfaces a full-value conflict with the winning row and never retries", async () => {
    const current = makeRow({ remote: true }, 5);
    const { calls, fetchFn } = recorder(() => ({
      status: 409,
      body: { error: "revision conflict", code: "ui_state_conflict", current },
    }));
    const client = new UIStateClient({ uiId: "react", fetch: fetchFn, debounceMs: 300 });
    const { sink, conflict, saved } = makeSink();

    client.queue(ADDRESS, { mode: "value", value: { local: true }, revision: 1 }, sink);
    await client.flush(ADDRESS);

    expect(calls).toHaveLength(1);
    expect(saved).toHaveLength(0);
    expect(conflict).toHaveLength(1);
    expect(conflict[0].current).toEqual(current);
    client.dispose();
  });
});

describe("transport", () => {
  it("maps a 413 body to UiStateTooLargeError", async () => {
    const { fetchFn } = recorder(() => ({
      status: 413,
      body: { error: "value too large", code: "ui_state_too_large", bytes: 900, cap: 800 },
    }));
    const client = new UIStateClient({ uiId: "react", fetch: fetchFn });
    await expect(
      client.put(ADDRESS.namespace, ADDRESS.key, { revision: 0, value: { big: true } }),
    ).rejects.toMatchObject({ bytes: 900, cap: 800 });
  });

  it("returns undefined for a 404 row read", async () => {
    const { fetchFn } = recorder(() => ({
      status: 404,
      body: { error: "not found", code: "ui_state_missing" },
    }));
    const client = new UIStateClient({ uiId: "react", fetch: fetchFn });
    await expect(client.get("theme", "active")).resolves.toBeUndefined();
  });

  it("issues the documented method and url for remove/reset", async () => {
    const { calls, fetchFn } = recorder(() => ({ status: 204 }));
    const client = new UIStateClient({ uiId: "react", fetch: fetchFn });

    await client.remove("prefs", "safeMode");
    await client.remove("surfaces", "media", "chat:12");
    await client.resetNamespace("layout");
    await client.resetUI();

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "DELETE /ui-state/react/prefs/safeMode?scope=ui",
      "DELETE /ui-state/react/surfaces/media?scope=chat%3A12",
      "DELETE /ui-state/react/layout?scope=ui",
      "DELETE /ui-state/react",
    ]);
  });

  it("posts the batch read body and parses limits and rows", async () => {
    const row = makeRow({ activeId: "default" }, 2, { namespace: "theme", key: "active", scope: "ui" });
    const { calls, fetchFn } = recorder((call) => {
      expect(call.method).toBe("POST");
      return { status: 200, body: { ui: "react", limits: LIMITS, rows: [row] } };
    });
    const client = new UIStateClient({ uiId: "react", fetch: fetchFn });

    const result = await client.read({ scopes: ["ui"], select: { theme: ["active"] } });

    expect(calls[0].url).toBe("/ui-state/read");
    expect(calls[0].body).toEqual({ ui: "react", scopes: ["ui"], select: { theme: ["active"] } });
    expect(calls[0].headers).toMatchObject({ "content-type": "application/json" });
    expect(result.ui).toBe("react");
    expect(result.limits).toEqual(LIMITS);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toEqual(row);
  });

  it("builds the index query only from non-empty filters", async () => {
    const { calls, fetchFn } = recorder(() => ({
      status: 200,
      body: {
        ui: "react",
        limits: LIMITS,
        rows: [{ ...makeRow(undefined, 1), value: undefined }],
        usage: { rows: 1, bytes: 2 },
      },
    }));
    const client = new UIStateClient({ uiId: "react", fetch: fetchFn });

    await client.index();
    await client.index({ scope: "ui", namespace: "theme" });

    expect(calls[0].url).toBe("/ui-state/react");
    expect(calls[1].url).toBe("/ui-state/react?scope=ui&namespace=theme");
  });
});

describe("value helpers", () => {
  it("mergePatch follows RFC 7396", () => {
    expect(mergePatch({ a: 1, b: { c: 2, d: 3 } }, { b: { c: 4 }, e: 5 })).toEqual({
      a: 1,
      b: { c: 4, d: 3 },
      e: 5,
    });
    expect(mergePatch({ a: 1, b: 2 }, { b: null })).toEqual({ a: 1 });
    expect(mergePatch(null, { a: 1 })).toEqual({ a: 1 });
    expect(mergePatch({ a: 1 }, { a: [1, 2] })).toEqual({ a: [1, 2] });
  });

  it("deepEqual compares nested objects and arrays", () => {
    expect(deepEqual({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true);
    expect(deepEqual({ a: 1 }, { a: 1, b: undefined } as unknown)).toBe(false);
    expect(deepEqual([1, 2], [2, 1])).toBe(false);
    expect(deepEqual(1, "1")).toBe(false);
  });
});
