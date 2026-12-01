import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { GuidedDraftStore } from "./guided-drafts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("guided draft store", () => {
  it("runs independent requests and accepts one while another is pending", async () => {
    const first = deferred<{ kind: string; scenario: { name: string; instruction: string } }>();
    const second = deferred<{ kind: string; scenario: { name: string; instruction: string } }>();
    let calls = 0;
    vi.spyOn(api.guided, "card").mockImplementation(() => {
      const result = calls++ === 0 ? first : second;
      return result.promise as never;
    });
    const store = new GuidedDraftStore();

    const one = store.start({ kind: "scenario", brief: "one", connectionId: 1 });
    const two = store.start({ kind: "scenario", brief: "two", connectionId: 1 });
    expect(store.get(one)?.status).toBe("running");
    expect(store.get(two)?.status).toBe("running");

    first.resolve({ kind: "scenario", scenario: { name: "one", instruction: "Fog." } });
    await vi.waitFor(() => expect(store.get(one)?.status).toBe("done"));
    store.accept(one);
    expect(store.get(one)?.accepted).toBe(true);
    expect(store.get(two)?.status).toBe("running");

    second.resolve({ kind: "scenario", scenario: { name: "two", instruction: "Rain." } });
    await vi.waitFor(() => expect(store.get(two)?.status).toBe("done"));
    expect(store.list().map((request) => request.status)).toEqual(["done", "done"]);
  });

  it("records request errors without blocking another request", async () => {
    vi.spyOn(api.guided, "card")
      .mockRejectedValueOnce(new Error("provider down"))
      .mockResolvedValueOnce({ kind: "universe", universe: { name: "ok", instructions: [] } });
    const store = new GuidedDraftStore();
    const failed = store.start({ kind: "universe", brief: "bad", connectionId: 1 });
    const good = store.start({ kind: "universe", brief: "good", connectionId: 1 });
    await vi.waitFor(() => expect(store.get(failed)?.status).toBe("error"));
    await vi.waitFor(() => expect(store.get(good)?.status).toBe("done"));
    expect(store.get(failed)?.error).toContain("provider down");
    expect(store.get(good)?.result?.universe?.name).toBe("ok");
  });

  it("dismisses and clears requests", () => {
    const store = new GuidedDraftStore();
    const id = store.start({ kind: "greeting", brief: "", connectionId: 1 });
    store.dismiss(id);
    expect(store.list()).toEqual([]);
    store.clear();
  });
});
