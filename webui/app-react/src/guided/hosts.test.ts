// Guided host bindings (ui-collections-guided.md 5.4): lookup by key, a
// ref-counted disposer that survives StrictMode's double mount, and a missing
// binding that answers `undefined` instead of throwing.

import { describe, expect, it, vi } from "vitest";
import {
  guidedHostFor,
  guidedHostKeys,
  registerGuidedHost,
} from "./hosts";
import type { GuidedHostBinding } from "./hosts";

function binding(overrides: Partial<GuidedHostBinding> = {}): GuidedHostBinding {
  return {
    key: "settings:universes#universe:Mira",
    kind: "universe",
    context: { scope: "profile" },
    apply: () => {},
    ...overrides,
  };
}

describe("guided host bindings", () => {
  it("binds by key and answers the latest closure", () => {
    const first = binding();
    const release = registerGuidedHost(first);
    try {
      expect(guidedHostFor(first.key)).toBe(first);
      expect(guidedHostKeys()).toEqual([first.key]);

      // A remount republishes the closure without adding a second binding.
      const second = binding({ apply: vi.fn() });
      const releaseSecond = registerGuidedHost(second);
      expect(guidedHostFor(first.key)).toBe(second);
      expect(guidedHostKeys()).toEqual([first.key]);
      releaseSecond();
      // One mount still holds the key, so the published closure stays.
      expect(guidedHostFor(first.key)).toBe(second);
    } finally {
      release();
    }
  });

  it("is ref-counted: the disposer of one mount keeps the other alive", () => {
    const host = binding({ key: "library:lorebook#entry:book:name" });
    const releaseA = registerGuidedHost(host);
    const releaseB = registerGuidedHost(host);

    releaseA();
    expect(guidedHostFor(host.key)).toBe(host);
    releaseB();
    expect(guidedHostFor(host.key)).toBeUndefined();
    expect(guidedHostKeys()).toEqual([]);
  });

  it("treats a repeated disposer call as a no-op", () => {
    const host = binding({ key: "settings:connections#connection:4" });
    const releaseA = registerGuidedHost(host);
    const releaseB = registerGuidedHost(host);
    releaseA();
    releaseA();
    expect(guidedHostFor(host.key)).toBe(host);
    releaseB();
    expect(guidedHostFor(host.key)).toBeUndefined();
  });

  it("keeps separate hosts separate", () => {
    const a = binding({ key: "settings:regex#rx:to_provider:1" });
    const b = binding({ key: "settings:regex#rx:from_provider:1", kind: "scenario" });
    const releaseA = registerGuidedHost(a);
    const releaseB = registerGuidedHost(b);
    try {
      expect(guidedHostKeys()).toEqual([a.key, b.key]);
      expect(guidedHostFor(b.key)?.kind).toBe("scenario");
    } finally {
      releaseA();
      releaseB();
    }
  });

  it("never throws for a missing key", () => {
    expect(guidedHostFor("settings:users#user:9")).toBeUndefined();
  });

  it("rejects a malformed key at registration", () => {
    expect(() => registerGuidedHost(binding({ key: "no-hash" }))).toThrow(/hostSurfaceId/);
    expect(() => registerGuidedHost(binding({ key: "#entity" }))).toThrow(/hostSurfaceId/);
    expect(() => registerGuidedHost(binding({ key: "surface#" }))).toThrow(/hostSurfaceId/);
    expect(() => registerGuidedHost(binding({ key: "a#b#c" }))).toThrow(/hostSurfaceId/);
  });
});
