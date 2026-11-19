// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { UI_DEFAULTS, applyUi, normalizeUi } from "./ui";

afterEach(() => {
  document.documentElement.style.cssText = "";
  document.getElementById("chronicles-ui-theme")?.remove();
  document.getElementById("chronicles-ui-custom")?.remove();
});

describe("normalizeUi", () => {
  it("defaults missing values", () => {
    expect(normalizeUi(undefined)).toEqual(UI_DEFAULTS);
    expect(normalizeUi({})).toEqual(UI_DEFAULTS);
    expect(normalizeUi("nope")).toEqual(UI_DEFAULTS);
  });

  it("accepts snake_case and camelCase", () => {
    const snake = normalizeUi({
      font_body: 17,
      line_height: 1.5,
      spacing: 1.1,
      radius: 10,
      custom_css: ":root { --x: 1; }",
      colors: { panel_raised: "#222222", border_strong: "#333333", accent: "#ABCDEF" },
    });
    expect(snake.fontBody).toBe(17);
    expect(snake.lineHeight).toBe(1.5);
    expect(snake.spacing).toBe(1.1);
    expect(snake.radius).toBe(10);
    expect(snake.customCss).toBe(":root { --x: 1; }");
    expect(snake.colors.panelRaised).toBe("#222222");
    expect(snake.colors.borderStrong).toBe("#333333");
    expect(snake.colors.accent).toBe("#abcdef");

    const camel = normalizeUi({
      fontBody: 15,
      lineHeight: 1.4,
      colors: { panelRaised: "#242424", borderStrong: "#343434" },
    });
    expect(camel.fontBody).toBe(15);
    expect(camel.colors.panelRaised).toBe("#242424");
    expect(camel.colors.borderStrong).toBe("#343434");
  });

  it("clamps out-of-range numbers", () => {
    const cfg = normalizeUi({
      font_body: 5,
      line_height: 9,
      spacing: 0,
      radius: 99,
    });
    expect(cfg.fontBody).toBe(11);
    expect(cfg.lineHeight).toBe(2.2);
    expect(cfg.spacing).toBe(0.75);
    expect(cfg.radius).toBe(16);
    // A sub-1 line height would overlap text; the floor is 1.1.
    expect(normalizeUi({ line_height: 0.5 }).lineHeight).toBe(1.1);
    expect(normalizeUi({ line_height: 0 }).lineHeight).toBe(0);
  });

  it("falls back on invalid colors and keeps an empty action", () => {
    const cfg = normalizeUi({
      colors: { accent: "blue", bg: "#12", text: "#abc", action: "" },
    });
    expect(cfg.colors.accent).toBe(UI_DEFAULTS.colors.accent);
    expect(cfg.colors.bg).toBe(UI_DEFAULTS.colors.bg);
    expect(cfg.colors.text).toBe("#abc");
    expect(cfg.colors.action).toBe("");
  });
});

describe("applyUi", () => {
  const theme = () => document.getElementById("chronicles-ui-theme")?.textContent ?? "";

  it("writes typography, spacing, radii, colors, and custom CSS", () => {
    applyUi(
      normalizeUi({
        font_body: 18,
        line_height: 1.6,
        spacing: 1.25,
        radius: 10,
        custom_css: ":root { --x: 1; }",
        colors: { accent: "#ff0000", bg: "#ffffff" },
      }),
    );
    expect(theme()).toContain("--ui-font-body: 18px");
    expect(theme()).toContain("--ui-font-label: 16px");
    expect(theme()).toContain("--ui-font-hint: 15px");
    expect(theme()).toContain("--ui-font-title: 19px");
    expect(theme()).toContain("--ui-line-height: 1.6");
    expect(theme()).toContain("--ui-space-1: 5px");
    expect(theme()).toContain("--ui-space-5: 30px");
    expect(theme()).toContain("--ui-radius: 10px");
    expect(theme()).toContain("--ui-radius-sm: 7px");
    expect(theme()).toContain("--ui-radius-lg: 13px");
    expect(theme()).toContain("--ui-bg: #ffffff");
    expect(theme()).toContain("--ui-accent: #ff0000");
    expect(theme()).toContain("--ui-accent-soft: rgba(255, 0, 0, 0.12)");
    expect(theme()).toContain("--ui-ring: 0 0 0 2px rgba(255, 0, 0, 0.35)");
    expect(document.getElementById("chronicles-ui-custom")?.textContent).toBe(
      ":root { --x: 1; }",
    );
  });

  it("removes the line-height override when set to default", () => {
    applyUi(normalizeUi({ line_height: 1.5 }));
    expect(theme()).toContain("--ui-line-height: 1.5");
    applyUi(normalizeUi({ line_height: 0 }));
    expect(theme()).not.toContain("--ui-line-height");
  });
});
