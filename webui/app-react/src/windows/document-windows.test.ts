// The document window port (ui-integration-remediation RM-1/R3.1). One slot per
// document, last-bind-wins, and a stale disposer that never clears a newer bind.

import { afterEach, describe, expect, it } from "vitest";
import type { TabRegistry } from "../shell/tabs/registry";
import type { WindowManager } from "./window-manager";
import { bindDocumentWindows, documentWindows, subscribeDocumentWindows } from "./document-windows";
import type { DocumentWindows } from "./document-windows";

function port(manager: Partial<WindowManager> = {}, tabs = {}): DocumentWindows {
  return { manager: manager as WindowManager, tabs: tabs as TabRegistry };
}

const disposers: Array<() => void> = [];

function bind(next: DocumentWindows): () => void {
  const dispose = bindDocumentWindows(next);
  disposers.push(dispose);
  return dispose;
}

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
});

describe("document window port", () => {
  it("is absent until a layer publishes one", () => {
    expect(documentWindows()).toBeUndefined();
  });

  it("returns the bound pair and clears it on dispose", () => {
    const pair = port();
    const dispose = bind(pair);
    expect(documentWindows()).toBe(pair);

    dispose();
    expect(documentWindows()).toBeUndefined();
    // Idempotent: a second call is not a clear of somebody else's bind.
    dispose();
    expect(documentWindows()).toBeUndefined();
  });

  it("does not let a stale disposer clear a newer bind", () => {
    const first = port();
    const second = port();
    const disposeFirst = bind(first);
    const disposeSecond = bind(second);
    expect(documentWindows()).toBe(second);

    disposeFirst();
    expect(documentWindows()).toBe(second);

    disposeSecond();
    expect(documentWindows()).toBeUndefined();
  });

  it("last bind wins and an unmount restores nothing", () => {
    const first = port();
    const second = port();
    const disposeFirst = bind(first);
    const disposeSecond = bind(second);

    disposeSecond();
    // No stack: the first pair is not restored by the newer layer's unmount.
    expect(documentWindows()).toBeUndefined();
    disposeFirst();
  });

  it("notifies subscribers on bind, rebind, and clear", () => {
    const seen: Array<DocumentWindows | undefined> = [];
    const unsubscribe = subscribeDocumentWindows(() => seen.push(documentWindows()));
    const first = port();
    const second = port();

    bind(first);
    bind(second);
    disposers[1]!();

    expect(seen).toEqual([first, second, undefined]);
    unsubscribe();

    bind(port());
    expect(seen).toHaveLength(3);
  });
});
