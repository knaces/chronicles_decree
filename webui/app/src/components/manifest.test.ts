// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// D-086 install path: the app ships as an installable standalone PWA. These
// checks keep the manifest, the shell tags, and the generated icons together.
const APP = new URL("../../", import.meta.url); // webui/app/
const PUBLIC = new URL("public/", APP);
const html = readFileSync(new URL("index.html", APP), "utf8");
const manifest = JSON.parse(readFileSync(new URL("manifest.json", PUBLIC), "utf8")) as {
  name: string;
  short_name: string;
  start_url: string;
  scope: string;
  display: string;
  theme_color: string;
  background_color: string;
  icons: { src: string; sizes: string; type: string; purpose?: string }[];
};

describe("PWA manifest", () => {
  it("is an installable standalone app at the served bundle path", () => {
    expect(manifest.name).toBe("Chronicles Decree");
    expect(manifest.short_name.length).toBeGreaterThan(0);
    expect(manifest.display).toBe("standalone");
    expect(manifest.start_url).toBe("/default/");
    expect(manifest.scope).toBe("/default/");
    expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(manifest.background_color).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it("ships the icons it advertises, including a maskable 512", () => {
    for (const icon of manifest.icons) {
      expect(icon.type).toBe("image/png");
      expect(existsSync(new URL(icon.src, PUBLIC))).toBe(true);
    }
    expect(manifest.icons.some((i) => i.sizes === "192x192")).toBe(true);
    expect(manifest.icons.some((i) => i.sizes === "512x512" && i.purpose !== "maskable")).toBe(true);
    expect(manifest.icons.some((i) => i.purpose === "maskable" && i.sizes === "512x512")).toBe(true);
  });

  it("links the manifest and install metadata from the app shell document", () => {
    expect(html).toContain('rel="manifest"');
    expect(html).toContain("/default/manifest.json");
    expect(html).toContain('name="theme-color"');
    expect(html).toContain('name="apple-mobile-web-app-capable"');
    expect(html).toContain('rel="apple-touch-icon"');
    expect(html).toContain("viewport-fit=cover");
    expect(existsSync(new URL("apple-touch-icon.png", PUBLIC))).toBe(true);
  });
});
