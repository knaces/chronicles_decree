// The global reduced-motion sheet (ui-foundation.md 6.5, P5 Phase 6): one
// `ui-base` block with one reduced-motion media query, imported between the
// tokens and the component styles so it overrides every surface.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC_DIR = [
  join(process.cwd(), "src"),
  join(process.cwd(), "app-react", "src"),
].find((candidate) => existsSync(join(candidate, "main.ts"))) as string;

const css = readFileSync(join(SRC_DIR, "a11y", "reduced-motion.css"), "utf8");
const body = css.replace(/\/\*[\s\S]*?\*\//g, "").trim();
const main = readFileSync(join(SRC_DIR, "main.ts"), "utf8");
const cssImports = [...main.matchAll(/^import "([^"]+\.css)";$/gm)].map((match) => match[1]);

describe("reduced motion sheet", () => {
  it("is one layered block holding one media query", () => {
    expect(body.startsWith("@layer ui-base {")).toBe(true);
    expect(body.endsWith("}")).toBe(true);
    expect([...body.matchAll(/@layer /g)]).toHaveLength(1);
    expect([...body.matchAll(/@media \(prefers-reduced-motion: reduce\)/g)]).toHaveLength(1);

    // The media query is nested: its opening brace precedes the layer's close.
    const mediaAt = body.indexOf("@media (prefers-reduced-motion: reduce)");
    expect(mediaAt).toBeGreaterThan(body.indexOf("@layer ui-base {"));
    expect(body.indexOf("@media", mediaAt + 1)).toBe(-1);
  });

  it("collapses animation, transition, and scroll behavior", () => {
    expect(body).toMatch(/html\s*{\s*scroll-behavior:\s*auto;/);
    expect(body).toMatch(/animation-duration:\s*0\.01ms !important;/);
    expect(body).toMatch(/animation-iteration-count:\s*1 !important;/);
    expect(body).toMatch(/transition-duration:\s*0\.01ms !important;/);
    expect(body).toMatch(/scroll-behavior:\s*auto !important;/);
    // Every element, including pseudo-elements.
    expect(body).toMatch(/\*,\s*\*::before,\s*\*::after/);
  });

  it("is imported after the tokens and before the component styles", () => {
    const sheet = cssImports.indexOf("./a11y/reduced-motion.css");
    expect(sheet).toBe(cssImports.indexOf("./design/tokens.css") + 1);
    expect(sheet).toBe(cssImports.indexOf("./design/app.css") - 1);
  });
});
