import { describe, expect, it } from "vitest";
import { GenerationQueue } from "../state/queue";

// Serialization: runs one item at a time, in order.
describe("GenerationQueue", () => {
  it("runs queued replies serially and in order", async () => {
    const seen: string[] = [];
    let running = 0;
    let maxRunning = 0;
    const q = new GenerationQueue(async (text) => {
      running++;
      maxRunning = Math.max(maxRunning, running);
      await new Promise((r) => setTimeout(r, 5));
      seen.push(text);
      running--;
    });

    q.enqueue("one");
    q.enqueue("two");
    q.enqueue("three");

    await new Promise((r) => setTimeout(r, 100));
    expect(seen).toEqual(["one", "two", "three"]);
    expect(maxRunning).toBe(1);
    expect(q.snapshot().every((i) => i.state === "done")).toBe(true);
  });

  it("records failures without blocking the next item", async () => {
    const q = new GenerationQueue(async (text) => {
      if (text === "bad") throw new Error("boom");
    });
    q.enqueue("bad");
    q.enqueue("good");
    await new Promise((r) => setTimeout(r, 50));
    const snap = q.snapshot();
    expect(snap[0].state).toBe("error");
    expect(snap[0].error).toContain("boom");
    expect(snap[1].state).toBe("done");
  });

  it("fires immediately with the current snapshot", () => {
    const q = new GenerationQueue(async () => {});
    q.enqueue("one");
    const seen: string[][] = [];
    const off = q.subscribe((items) => seen.push(items.map((item) => item.text)));
    off();
    expect(seen).toEqual([["one"]]);
  });
});