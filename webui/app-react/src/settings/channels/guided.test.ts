// Guided-template writes (ui-editor-shell.md 9.2.3): one override per changed
// kind, reset (blank fields) through DELETE, unconditional token `""`.

import { afterEach, describe, expect, it, vi } from "vitest";
import { createGuidedChannel } from "./guided";

interface FetchCall {
  url: string;
  method: string;
  body: unknown;
}

function stubFetch(handler: (call: FetchCall) => unknown): FetchCall[] {
  const calls: FetchCall[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: { method?: string; body?: string }) => {
    const call: FetchCall = {
      url,
      method: init?.method ?? "GET",
      body: init?.body === undefined ? undefined : JSON.parse(init.body),
    };
    calls.push(call);
    const body = handler(call);
    return {
      ok: true,
      status: 200,
      json: async () => body,
      text: async () => JSON.stringify(body),
    };
  });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const GUIDED = {
  catalog: {},
  scopes: [
    { kind: "universe", template: "U", schema: "S", custom: false },
    { kind: "scenario", template: "Sc", schema: "Ss", custom: true },
  ],
};

describe("createGuidedChannel", () => {
  it("loads the effective guide map with an unconditional token", async () => {
    stubFetch(() => GUIDED);
    const channel = createGuidedChannel();
    const loaded = await channel.load();
    expect(loaded.token).toBe("");
    expect(loaded.value).toEqual({
      universe: { template: "U", schema: "S" },
      scenario: { template: "Sc", schema: "Ss" },
    });
  });

  it("requires a non-blank schema to parse as JSON and allows a blank reset", () => {
    const channel = createGuidedChannel();
    expect(
      channel.validate?.({
        universe: { template: "U", schema: '{"kind":"object"}' },
      }),
    ).toBeNull();
    expect(
      channel.validate?.({ universe: { template: "U", schema: "{ nope" } }),
    ).toEqual({ "universe.schema": "Invalid JSON" });
    // Blank is the reset dispatch, never a validation failure.
    expect(
      channel.validate?.({ universe: { template: "", schema: "" } }),
    ).toBeNull();
  });

  it("PUTs every scope with both fields exactly as given, never DELETE", async () => {
    const calls = stubFetch(() => GUIDED);
    const channel = createGuidedChannel();

    await channel.writer(
      {
        universe: { template: "U2", schema: "S" },
        scenario: { template: "", schema: "" },
      },
      "",
      { overwrite: false },
    );

    const writes = calls.filter((call) => call.method !== "GET");
    expect(writes).toEqual([
      { url: "/guided/universe", method: "PUT", body: { template: "U2", schema: "S" } },
      { url: "/guided/scenario", method: "PUT", body: { template: "", schema: "" } },
    ]);
    // Reset is the page's DELETE command; the writer never issues one.
    expect(writes.some((call) => call.method === "DELETE")).toBe(false);
    // The writer re-reads the effective map for its echo.
    expect(calls[calls.length - 1].url).toBe("/guided");
  });

  it("echoes a blank field blank and takes the server value for a filled one", async () => {
    stubFetch(() => GUIDED);
    const channel = createGuidedChannel();

    const echo = await channel.writer(
      {
        universe: { template: "", schema: "" },
        scenario: { template: "Sc2", schema: "Ss" },
      },
      "",
      { overwrite: false },
    );

    // A blank override is stored blank (inherit); the seeded text is the
    // effective read, not the draft baseline, so the save is not left dirty.
    expect(echo.value).toEqual({
      universe: { template: "", schema: "" },
      scenario: { template: "Sc", schema: "Ss" },
    });
  });
});
