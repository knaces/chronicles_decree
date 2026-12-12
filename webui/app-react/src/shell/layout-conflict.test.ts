// Second-window `layout/shell` conflict proof (ui-foundation.md 7.2).
//
// Real row store + real transport client: the layout row is shared by every
// window of one UI, so a stale patch must 409, merge the other window's class
// into a full-value retry, and never overwrite it. P1 owns the retry loop; these
// tests pin the shape the P2 writer hands it (a patch naming only the classes
// this window changed) and the terminal stale state.

import { describe, expect, it } from "vitest";
import { createRowStore } from "../host/ui-state-row";
import { UIStateClient } from "../host/ui-state-client";
import type { FetchLike, Row } from "../host/ui-state-client";
import { memoryStorage } from "../test/rows";
import { createLayoutWriter } from "./layout-state";

const UI_ID = "react";
const URL = "/ui-state/react/layout/shell?scope=ui";

interface Reply {
  status: number;
  body: unknown;
}

interface Sent {
  url: string;
  method: string;
  body: Record<string, unknown>;
}

function stubFetch(replies: Reply[]): { fetch: FetchLike; sent: Sent[] } {
  const sent: Sent[] = [];
  let index = 0;
  const fetch: FetchLike = async (url, init) => {
    const reply = replies[Math.min(index, replies.length - 1)];
    index += 1;
    sent.push({
      url,
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? JSON.parse(init.body) : {},
    });
    return {
      ok: reply.status >= 200 && reply.status < 300,
      status: reply.status,
      async json() {
        return reply.body;
      },
    };
  };
  return { fetch, sent };
}

function row(revision: number, value: unknown): Row {
  return {
    namespace: "layout",
    key: "shell",
    scope: "ui",
    revision,
    schemaVersion: 1,
    updatedAt: 1000 + revision,
    bytes: 32,
    value,
  };
}

function conflict(current: Row): Reply {
  return {
    status: 409,
    body: { error: "revision conflict", code: "ui_state_conflict", current },
  };
}

/** The other window's class, already stored at revision 7. */
const OTHER_WINDOW = { xl: { left: 300, right: 340 } };
const THIS_WINDOW = { wide: { left: 260, right: 300 } };

function setup(replies: Reply[]) {
  const { fetch, sent } = stubFetch(replies);
  const client = new UIStateClient({ uiId: UI_ID, fetch, debounceMs: 0, retries: 3 });
  const store = createRowStore({
    uiId: UI_ID,
    namespace: "layout",
    key: "shell",
    client,
    storage: memoryStorage(),
  });
  store.applyRemote(row(7, OTHER_WINDOW));
  const writer = createLayoutWriter({ store });
  return { client, store, writer, sent };
}

describe("layout/shell second-window conflict", () => {
  it("retries once with the merged full value and keeps both classes", async () => {
    const { store, writer, sent } = setup([
      conflict(row(8, OTHER_WINDOW)),
      { status: 200, body: row(9, { ...OTHER_WINDOW, ...THIS_WINDOW }) },
    ]);

    writer.apply("wide", { left: 260, right: 300 });
    await writer.flush();

    expect(sent).toHaveLength(2);

    // Attempt 1: the cheap merge patch, naming only this window's class.
    expect(sent[0].method).toBe("PUT");
    expect(sent[0].url).toBe(URL);
    expect(Object.keys(sent[0].body.patch as Record<string, unknown>)).toEqual(["wide"]);
    expect(sent[0].body).toEqual({
      revision: 7,
      schemaVersion: 1,
      patch: { wide: { left: 260, right: 300 } },
    });

    // Attempt 2: the merged document at the revision the 409 reported, so the
    // other window's `xl` survives verbatim.
    expect(sent[1].body).toEqual({
      revision: 8,
      schemaVersion: 1,
      value: {
        xl: { left: 300, right: 340 },
        wide: { left: 260, right: 300 },
      },
    });
    expect(sent[1].body.patch).toBeUndefined();

    const state = store.getState();
    expect(state.status).toBe("idle");
    expect(state.pending).toBe(false);
    expect(state.revision).toBe(9);
    expect(state.value).toEqual({
      xl: { left: 300, right: 340 },
      wide: { left: 260, right: 300 },
    });
    expect(writer.pending()).toBeUndefined();
  });

  it("ends stale with pending kept when every attempt conflicts", async () => {
    const { client, store, writer, sent } = setup([
      conflict(row(8, OTHER_WINDOW)),
      conflict(row(9, OTHER_WINDOW)),
      conflict(row(10, OTHER_WINDOW)),
    ]);

    writer.apply("wide", { left: 260, right: 300 });
    await writer.flush();

    // `retries: 3` is a total attempt budget: one patch, two merged retries.
    expect(sent).toHaveLength(3);
    expect(sent[0].body.patch).toBeDefined();
    expect(sent[1].body).toEqual({
      revision: 8,
      schemaVersion: 1,
      value: { xl: { left: 300, right: 340 }, wide: { left: 260, right: 300 } },
    });
    expect(sent[2].body).toEqual({
      revision: 9,
      schemaVersion: 1,
      value: { xl: { left: 300, right: 340 }, wide: { left: 260, right: 300 } },
    });

    const state = store.getState();
    expect(state.status).toBe("stale");
    expect(state.pending).toBe(true);
    // The local value keeps this window's class: the write is not lost.
    expect(state.value).toEqual({
      xl: { left: 300, right: 340 },
      wide: { left: 260, right: 300 },
    });
    expect(client.hasPending(store.address)).toBe(false);
  });
});
