// Serialized generation queue: one reply at a time per window.
import type { QueueItem } from "../api/types";

export type QueueListener = (items: QueueItem[]) => void;

export class GenerationQueue {
  private items: QueueItem[] = [];
  private nextId = 1;
  private running = false;
  private listeners = new Set<QueueListener>();

  constructor(private readonly run: (text: string) => Promise<void>) {}

  subscribe(cb: QueueListener): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  snapshot(): QueueItem[] {
    return this.items.map((i) => ({ ...i }));
  }

  private emit(): void {
    const snap = this.snapshot();
    for (const cb of this.listeners) cb(snap);
  }

  enqueue(text: string): void {
    this.items.push({ id: this.nextId++, text, state: "pending" });
    this.emit();
    void this.pump();
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (;;) {
        const next = this.items.find((i) => i.state === "pending");
        if (!next) break;
        next.state = "running";
        this.emit();
        try {
          await this.run(next.text);
          next.state = "done";
        } catch (err) {
          next.state = "error";
          next.error = err instanceof Error ? err.message : String(err);
        }
        this.emit();
        // Keep finished items for a short history, drop the oldest.
        if (this.items.length > 20) this.items = this.items.slice(-20);
      }
    } finally {
      this.running = false;
    }
  }
}