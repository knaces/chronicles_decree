// Guided session store (ui-collections-guided.md 5.4): start/retry/accept/
// dismiss/reset, a frozen retry body, per-host session isolation, and no clear
// on a window close or host unmount. The host save clears only inserted
// results; a running request keeps going.

import { describe, expect, it, vi } from "vitest";
import type { GuidedRequestBody, GuidedResult } from "./types";
import { guidedSessionKey } from "./types";
import { createGuidedStore } from "./store";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const KEY = guidedSessionKey("library:universes", "7L7_Harbor", "scenario");

function scenarioResult(name: string): GuidedResult {
  return { kind: "scenario", scenario: { name } };
}

function requestsOf(
  store: ReturnType<typeof createGuidedStore>,
  key = KEY,
): import("./types").GuidedRequest[] {
  return store.getState()[key]?.byKind.scenario.requests ?? [];
}

describe("guided store", () => {
  it("starts a request, records the result, and accepts it", async () => {
    const bodies: GuidedRequestBody[] = [];
    const store = createGuidedStore({
      submit: async (body) => {
        bodies.push(body);
        return scenarioResult("low_tide");
      },
    });

    const id = store.start(KEY, { connectionId: 3, brief: "fog", label: "Fog" });
    expect(requestsOf(store)[0]?.status).toBe("running");

    await vi.waitFor(() => expect(requestsOf(store)[0]?.status).toBe("done"));
    expect(requestsOf(store)[0]?.result?.scenario?.name).toBe("low_tide");
    expect(requestsOf(store)[0]?.attempts).toBe(1);
    expect(bodies[0]).toEqual({
      kind: "scenario",
      input: "fog",
      connection_id: 3,
    });

    store.accept(KEY, id);
    expect(requestsOf(store)[0]?.accepted).toBe(true);
  });

  it("retries with the frozen body, never the edited brief", async () => {
    const bodies: GuidedRequestBody[] = [];
    const first = deferred<GuidedResult>();
    let calls = 0;
    const store = createGuidedStore({
      submit: (body) => {
        calls += 1;
        bodies.push(body);
        return calls === 1 ? first.promise : Promise.resolve(scenarioResult("second"));
      },
    });

    const id = store.start(KEY, { connectionId: 1, brief: "one" });
    first.reject(new Error("provider down"));
    await vi.waitFor(() => expect(requestsOf(store)[0]?.status).toBe("error"));
    expect(requestsOf(store)[0]?.error).toBe("provider down");

    store.setInputs(KEY, { brief: "two" });
    store.retry(KEY, id);
    await vi.waitFor(() => expect(requestsOf(store)[0]?.status).toBe("done"));

    expect(bodies[1]?.input).toBe("one");
    expect(requestsOf(store)[0]?.attempts).toBe(2);
  });

  it("cannot retry an accepted request", async () => {
    let calls = 0;
    const store = createGuidedStore({
      submit: async () => {
        calls += 1;
        return scenarioResult("one");
      },
    });

    const id = store.start(KEY, { connectionId: 1, brief: "one" });
    await vi.waitFor(() => expect(requestsOf(store)[0]?.status).toBe("done"));
    store.accept(KEY, id);
    store.retry(KEY, id);

    expect(calls).toBe(1);
    expect(requestsOf(store)[0]?.status).toBe("done");
    expect(requestsOf(store)[0]?.attempts).toBe(1);
  });

  it("keeps requests across a subscriber mount/unmount cycle", async () => {
    const store = createGuidedStore({ submit: async () => scenarioResult("one") });
    const id = store.start(KEY, { connectionId: 1, brief: "one" });
    await vi.waitFor(() => expect(requestsOf(store)[0]?.status).toBe("done"));

    const unsubscribe = store.subscribe(() => {});
    unsubscribe();

    expect(requestsOf(store).map((request) => request.id)).toEqual([id]);
  });

  it("dismisses a request and ignores a result that lands later", async () => {
    const gate = deferred<GuidedResult>();
    const store = createGuidedStore({ submit: () => gate.promise });
    const id = store.start(KEY, { connectionId: 1, brief: "one" });

    store.dismiss(KEY, id);
    expect(requestsOf(store)).toEqual([]);

    gate.resolve(scenarioResult("late"));
    await gate.promise;
    await Promise.resolve();
    expect(requestsOf(store)).toEqual([]);
  });

  it("clears inserted results on host save but leaves a running request", async () => {
    const one = deferred<GuidedResult>();
    const two = deferred<GuidedResult>();
    const store = createGuidedStore({
      submit: (body) => (body.input === "one" ? one.promise : two.promise),
    });

    const first = store.start(KEY, { connectionId: 1, brief: "one" });
    const second = store.start(KEY, { connectionId: 1, brief: "two" });
    one.resolve(scenarioResult("one"));
    await vi.waitFor(() => expect(requestsOf(store)[0]?.status).toBe("done"));
    store.accept(KEY, first);

    store.clearAccepted(KEY);
    expect(requestsOf(store).map((request) => request.id)).toEqual([second]);
    expect(requestsOf(store)[0]?.status).toBe("running");

    two.resolve(scenarioResult("two"));
    await vi.waitFor(() => expect(requestsOf(store)[0]?.status).toBe("done"));
  });

  it("reset clears only its own session's inputs and requests", async () => {
    const other = guidedSessionKey("library:universes", "7L7_Other", "scenario");
    const store = createGuidedStore({ submit: async () => scenarioResult("one") });
    const id = store.start(KEY, { connectionId: 1, brief: "one" });
    store.start(other, { connectionId: 2, brief: "other" });
    await vi.waitFor(() => expect(requestsOf(store)[0]?.status).toBe("done"));

    store.reset(KEY);

    expect(requestsOf(store)).toEqual([]);
    expect(store.getState()[KEY]?.byKind.scenario.inputs.brief).toBe("");
    expect(requestsOf(store, other).map((request) => request.id)).not.toContain(id);
    expect(requestsOf(store, other)).toHaveLength(1);
  });

  it("records an unusable result as an error and a bad key as a programmer error", async () => {
    const store = createGuidedStore({
      submit: async () => ({ kind: "scenario" }),
    });
    store.start(KEY, { connectionId: 1, brief: "one" });
    await vi.waitFor(() => expect(requestsOf(store)[0]?.status).toBe("error"));
    expect(requestsOf(store)[0]?.error).toContain("nothing usable");

    expect(() => store.start("bad-key", { connectionId: 1, brief: "x" })).toThrow(
      /invalid session key/,
    );
  });
});
