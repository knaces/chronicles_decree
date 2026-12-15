// Cascade contract guard (ui-foundation.md F-04, 6.5): `main.ts` owns the layer
// statement and must import a sheet for every layer the statement names. The
// contextmenu sheet is unconditional; only its provider is per screen (F-10a).

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC_DIR = [
  join(process.cwd(), "src"),
  join(process.cwd(), "app-react", "src"),
].find((candidate) => existsSync(candidate)) as string;

const LAYER_ORDER =
  "@layer mantine, mantine-contextmenu, mantine-window, mantine-border-animate, " +
  "ui-base, ui-components, ui-overrides;";

const SHEETS = [
  "./design/layers.css",
  "@mantine/core/styles.layer.css",
  "mantine-contextmenu/styles.layer.css",
  "@mantine/notifications/styles.layer.css",
  "@mantine/spotlight/styles.layer.css",
  "@gfazioli/mantine-window/styles.layer.css",
  "@gfazioli/mantine-border-animate/styles.layer.css",
  "./design/tokens.css",
  "./a11y/reduced-motion.css",
  "./design/app.css",
];

function source(...segments: string[]): string {
  return readFileSync(join(SRC_DIR, ...segments), "utf8");
}

const main = source("main.ts");
const layers = source("design", "layers.css");
const cssImports = [...main.matchAll(/^import "([^"]+\.css)";$/gm)].map((match) => match[1]);

describe("layer order", () => {
  it("is one statement and nothing else", () => {
    const body = layers.replace(/\/\*[\s\S]*?\*\//g, "").trim();
    expect(body).toBe(LAYER_ORDER);
  });

  it("is the first css import of the entry module", () => {
    expect(cssImports[0]).toBe("./design/layers.css");
    expect(main).toContain('import "./design/layers.css";');
  });

  it("imports a sheet for every named layer", () => {
    expect(cssImports).toEqual(SHEETS);
  });

  it("never mounts the contextmenu provider in the entry", () => {
    expect(main).not.toContain("ContextMenuProvider");
    expect(main).not.toMatch(/import\([^)]*mantine-contextmenu/);
  });
});
