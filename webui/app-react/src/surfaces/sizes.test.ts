// The one size table (ui-remaining-surfaces.md 5.2/5.3, section 6): every kind
// carries an explicit preferred size and the shared 320x240 floor, `sizeFor` throws
// instead of falling back to a legacy rectangle, and no other module under
// `src/surfaces/**` names a frame width or height.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listSurfaces, surfaceFor } from "./registry";
import { SURFACE_SIZES, sizeFor } from "./sizes";
import "./index";
import type { SurfaceKind } from "./types";

const MIN_SURFACE_SIZE = { width: 320, height: 240 };

describe("SURFACE_SIZES", () => {
  it("gives every registered kind an explicit preferred size and the shared floor", () => {
    for (const def of listSurfaces()) {
      const rule = sizeFor(def.kind);
      expect(def.defaultSize, def.kind).toEqual(rule.defaultSize);
      expect(def.minSize, def.kind).toEqual(MIN_SURFACE_SIZE);
      expect(rule.defaultSize.width, def.kind).toBeGreaterThanOrEqual(MIN_SURFACE_SIZE.width);
      expect(rule.defaultSize.height, def.kind).toBeGreaterThanOrEqual(MIN_SURFACE_SIZE.height);
    }
  });

  it("covers every kind, including the dev-only one", () => {
    const kinds = [...listSurfaces().map((def) => def.kind), "dev" as SurfaceKind].sort();
    expect(Object.keys(SURFACE_SIZES).sort()).toEqual(kinds);
  });

  it("keeps guided's single 960x720 definition", () => {
    expect(sizeFor("guided").defaultSize).toEqual({ width: 960, height: 720 });
    expect(surfaceFor("guided")?.defaultSize).toEqual(sizeFor("guided").defaultSize);
  });

  it("throws for a kind with no row instead of falling back", () => {
    expect(() => sizeFor("ghost" as SurfaceKind)).toThrow(/no size registered for "ghost"/);
  });
});

describe("no size literal outside the table", () => {
  const SRC_DIR = [
    join(process.cwd(), "src"),
    join(process.cwd(), "app-react", "src"),
  ].find((candidate) => existsSync(candidate)) as string;

  function surfaceSources(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return surfaceSources(path);
      return /\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [path] : [];
    });
  }

  // A pixel width/height literal. A percentage, `calc()`, or custom property is a
  // layout instruction, not a size stored in a second table.
  const FRAME_SIZE_LITERAL = /\b(?:width|height)\s*:\s*(?:\d+|"\d+(?:px)?"|'\d+(?:px)?')/;

  it("declares none under src/surfaces outside sizes.ts", () => {
    const offenders = surfaceSources(join(SRC_DIR, "surfaces"))
      .filter((path) => !path.endsWith("sizes.ts"))
      .flatMap((path) =>
        readFileSync(path, "utf8")
          .split("\n")
          .flatMap((text, index) =>
            FRAME_SIZE_LITERAL.test(text) ? [`${path}:${index + 1}: ${text.trim()}`] : [],
          ),
      );
    expect(offenders).toEqual([]);
  });
});
