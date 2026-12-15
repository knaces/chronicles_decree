import { describe, expect, it } from "vitest";
import {
  canHost,
  defineSurface,
  popoutAllowed,
  surfaceIdFor,
} from "./editor-surface";
import type { EditorSurfaceDef, EditorTransferHost } from "./editor-surface";

function def(overrides: Partial<EditorSurfaceDef> = {}): EditorSurfaceDef {
  return {
    id: "settings:defaults",
    title: "Defaults",
    icon: null,
    scope: "profile",
    allowedHosts: ["page", "window", "popout"],
    bounds: "page",
    saveModel: "draft",
    render: () => null,
    ...overrides,
  };
}

describe("defineSurface", () => {
  it("accepts and returns a valid declaration unchanged", () => {
    const surface = def();
    expect(defineSurface(surface)).toBe(surface);
  });

  it("rejects an empty title", () => {
    expect(() => defineSurface(def({ title: "" }))).toThrow(/title is required/);
    expect(() => defineSurface(def({ title: "   " }))).toThrow(/title is required/);
  });

  it("rejects a missing or unknown bound", () => {
    const missing = { ...def() } as Record<string, unknown>;
    delete missing.bounds;
    expect(() => defineSurface(missing as unknown as EditorSurfaceDef)).toThrow(
      /bounds is required/,
    );
    expect(() =>
      defineSurface(def({ bounds: "wide" as unknown as EditorSurfaceDef["bounds"] })),
    ).toThrow(/unknown bounds "wide"/);
  });

  it("rejects a rail host and an empty host list", () => {
    expect(() =>
      defineSurface(
        def({ allowedHosts: ["page", "rail" as unknown as EditorTransferHost] }),
      ),
    ).toThrow(/host "rail" is not allowed/);
    expect(() => defineSurface(def({ allowedHosts: [] }))).toThrow(
      /at least one host is required/,
    );
  });
});

describe("canHost", () => {
  it("accepts declared hosts and rejects dialog", () => {
    const surface = def();
    expect(canHost(surface, "page")).toBe(true);
    expect(canHost(surface, "window")).toBe(true);
    expect(canHost(surface, "dialog")).toBe(false);
    expect(canHost(def({ allowedHosts: ["page"] }), "window")).toBe(false);
  });
});

describe("popoutAllowed", () => {
  it("follows E-06: never while dirty", () => {
    const surface = def();
    expect(popoutAllowed(surface, false)).toBe(true);
    expect(popoutAllowed(surface, true)).toBe(false);
    expect(popoutAllowed(def({ allowedHosts: ["page", "window"] }), false)).toBe(false);
  });
});

describe("surfaceIdFor", () => {
  it("produces one id grammar per surface family", () => {
    expect(surfaceIdFor("settings", "defaults")).toBe("settings:defaults");
    expect(surfaceIdFor("library", "connections")).toBe("library:connections");
  });
});