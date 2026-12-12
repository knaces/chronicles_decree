import { describe, expect, it } from "vitest";
import {
  SHIPPED_PALETTES,
  SHIPPED_UI_CONFIG,
  THEME_ITEM_CAP,
  UI_CONFIG_LIMITS,
  copyThemeItem,
  createShippedUiConfig,
  createThemeEnvelope,
  deleteThemeItem,
  normalizeUiConfig,
  resolveThemeEnvelope,
} from "./ui-config";
import type { ThemeEnvelope, ThemeItem } from "./ui-config";

function asJson(value: unknown): string {
  return JSON.stringify(value);
}

function shippedEnvelopeWith(config: Record<string, unknown>, id = "default") {
  return {
    activeId: id,
    themes: [{ id, name: "Default", config }],
  };
}

describe("normalizeUiConfig", () => {
  it("is total for undefined, null, and non-objects", () => {
    for (const value of [undefined, null, 42, "dark", [], true]) {
      const config = normalizeUiConfig(value);
      expect(asJson(config)).toBe(asJson(SHIPPED_UI_CONFIG));
      expect(config.colors).toEqual(SHIPPED_PALETTES.dark);
    }
  });

  it("is total for an empty object", () => {
    expect(asJson(normalizeUiConfig({}))).toBe(asJson(SHIPPED_UI_CONFIG));
  });

  it("falls back to dark and comfortable for unknown enums", () => {
    const config = normalizeUiConfig({ colorScheme: "auto", sizePreset: "cozy" });
    expect(config.colorScheme).toBe("dark");
    expect(config.sizePreset).toBe("comfortable");
  });

  it("clamps every numeric setting into its range", () => {
    const low = normalizeUiConfig({
      fontBody: -4,
      fontChat: 2,
      lineHeight: -1,
      spacing: 0,
      radius: -12,
    });
    expect(low.fontBody).toBe(UI_CONFIG_LIMITS.fontBody.min);
    expect(low.fontChat).toBe(UI_CONFIG_LIMITS.fontChat.min);
    expect(low.lineHeight).toBe(0);
    expect(low.spacing).toBe(UI_CONFIG_LIMITS.spacing.min);
    expect(low.radius).toBe(UI_CONFIG_LIMITS.radius.min);

    const high = normalizeUiConfig({
      fontBody: 400,
      fontChat: 400,
      lineHeight: 9,
      spacing: 9,
      radius: 400,
    });
    expect(high.fontBody).toBe(UI_CONFIG_LIMITS.fontBody.max);
    expect(high.fontChat).toBe(UI_CONFIG_LIMITS.fontChat.max);
    expect(high.lineHeight).toBe(UI_CONFIG_LIMITS.lineHeight.max);
    expect(high.spacing).toBe(UI_CONFIG_LIMITS.spacing.max);
    expect(high.radius).toBe(UI_CONFIG_LIMITS.radius.max);
  });

  it("keeps 0 as the browser line height and raises strays into range", () => {
    expect(normalizeUiConfig({ lineHeight: 0 }).lineHeight).toBe(0);
    expect(normalizeUiConfig({ lineHeight: 0.4 }).lineHeight).toBe(1.1);
    expect(normalizeUiConfig({ lineHeight: 1.6 }).lineHeight).toBe(1.6);
  });

  it("only accepts a string customCss", () => {
    expect(normalizeUiConfig({ customCss: 12 }).customCss).toBe("");
    expect(normalizeUiConfig({ customCss: ":root{}" }).customCss).toBe(":root{}");
  });

  it("fills a missing or partial palette from the shipped preset", () => {
    const config = normalizeUiConfig({
      colorScheme: "light",
      palettes: { light: { bg: "#101010" }, dark: "nope" },
    });
    expect(config.palettes.light.bg).toBe("#101010");
    expect(config.palettes.light.panel).toBe(SHIPPED_PALETTES.light.panel);
    expect(config.palettes.light.action).toBe(SHIPPED_PALETTES.light.action);
    expect(config.palettes.dark).toEqual(SHIPPED_PALETTES.dark);
    expect(config.palettes.contrast).toEqual(SHIPPED_PALETTES.contrast);
  });

  it("exposes colors as a non-enumerable getter for the active scheme", () => {
    const config = normalizeUiConfig({ colorScheme: "contrast" });
    expect(config.colors).toBe(config.palettes.contrast);
    expect(Object.keys(config)).not.toContain("colors");
    expect(asJson(config)).not.toContain('"colors"');

    const destructured = config.colors;
    expect(destructured.accent).toBe(SHIPPED_PALETTES.contrast.accent);

    const switched = normalizeUiConfig({ colorScheme: "light" });
    expect(switched.colors).toBe(switched.palettes.light);
  });

  it("serializes exactly the stored config keys", () => {
    expect(Object.keys(JSON.parse(asJson(SHIPPED_UI_CONFIG))).sort()).toEqual([
      "colorScheme",
      "customCss",
      "fontBody",
      "fontChat",
      "lineHeight",
      "palettes",
      "radius",
      "sizePreset",
      "spacing",
    ]);
  });
});

describe("createThemeEnvelope", () => {
  it("is one default item holding the shipped config", () => {
    const envelope = createThemeEnvelope();
    expect(envelope.activeId).toBe("default");
    expect(envelope.themes).toHaveLength(1);
    expect(envelope.themes[0].id).toBe("default");
    expect(envelope.themes[0].name).toBe("Default");
    expect(asJson(envelope.themes[0].config)).toBe(asJson(SHIPPED_UI_CONFIG));
  });
});

describe("resolveThemeEnvelope", () => {
  it("renders the shipped defaults for a missing row", () => {
    for (const value of [undefined, null, "dark", 7]) {
      const resolved = resolveThemeEnvelope(value);
      expect(resolved.fallbacks).toEqual(["missing-row"]);
      expect(asJson(resolved.config)).toBe(asJson(SHIPPED_UI_CONFIG));
      expect(resolved.envelope.themes).toHaveLength(1);
      expect(resolved.envelope.activeId).toBe("default");
    }
  });

  it("reports an empty themes array as a missing row", () => {
    const resolved = resolveThemeEnvelope({ activeId: "default", themes: [] });
    expect(resolved.fallbacks).toEqual(["missing-row"]);
    expect(asJson(resolved.config)).toBe(asJson(SHIPPED_UI_CONFIG));
  });

  it("resolves the active item without fallbacks", () => {
    const base = JSON.parse(asJson(SHIPPED_UI_CONFIG)) as Record<string, unknown>;
    const resolved = resolveThemeEnvelope(
      shippedEnvelopeWith({ ...base, colorScheme: "light", fontBody: 18 }),
    );
    expect(resolved.fallbacks).toEqual([]);
    expect(resolved.config.colorScheme).toBe("light");
    expect(resolved.config.fontBody).toBe(18);
    expect(resolved.envelope.themes).toHaveLength(1);
  });

  it("falls back to the first item when activeId dangles", () => {
    const resolved = resolveThemeEnvelope({
      activeId: "gone",
      themes: [
        { id: "first", name: "First", config: { colorScheme: "light" } },
        { id: "second", name: "Second", config: { colorScheme: "contrast" } },
      ],
    });
    expect(resolved.fallbacks).toContain("missing-active-item");
    expect(resolved.envelope.activeId).toBe("first");
    expect(resolved.config.colorScheme).toBe("light");
    expect(resolved.envelope.themes).toHaveLength(2);
  });

  it("names each palette it seeds from the shipped preset", () => {
    const resolved = resolveThemeEnvelope(shippedEnvelopeWith({}));
    expect(resolved.fallbacks).toEqual([
      "missing-palette:light",
      "missing-palette:dark",
      "missing-palette:contrast",
    ]);
    expect(resolved.config.palettes.dark).toEqual(SHIPPED_PALETTES.dark);
  });

  it("does not report a palette the row carries", () => {
    const resolved = resolveThemeEnvelope(
      shippedEnvelopeWith({ palettes: { dark: SHIPPED_PALETTES.dark } }),
    );
    expect(resolved.fallbacks).not.toContain("missing-palette:dark");
    expect(resolved.fallbacks).toContain("missing-palette:light");
    expect(resolved.fallbacks).toContain("missing-palette:contrast");
  });

  it("drops invalid items and names the fallback", () => {
    const resolved = resolveThemeEnvelope({
      activeId: "ok",
      themes: [null, 3, { name: "No id" }, { id: "ok", name: "Ok", config: {} }],
    });
    expect(resolved.fallbacks).toContain("invalid-item");
    expect(resolved.envelope.themes.map((item) => item.id)).toEqual(["ok"]);
    expect(resolved.config.colorScheme).toBe("dark");
  });

  it("accepts a full 12-item envelope", () => {
    const base = JSON.parse(asJson(createThemeEnvelope().themes[0].config)) as Record<
      string,
      unknown
    >;
    const themes = Array.from({ length: 12 }, (_, index) => ({
      id: `theme-${index}`,
      name: `Theme ${index}`,
      config: base,
    }));
    const resolved = resolveThemeEnvelope({ activeId: "theme-7", themes });
    expect(resolved.fallbacks).toEqual([]);
    expect(resolved.envelope.themes).toHaveLength(12);
    expect(resolved.envelope.activeId).toBe("theme-7");
  });

  it("cuts a 13th item at the cap", () => {
    const base = JSON.parse(asJson(createThemeEnvelope().themes[0].config)) as unknown;
    const themes = Array.from({ length: 13 }, (_, index) => ({
      id: `theme-${index}`,
      name: `Theme ${index}`,
      config: base,
    }));
    const resolved = resolveThemeEnvelope({ activeId: "theme-0", themes });
    expect(resolved.envelope.themes).toHaveLength(12);
  });

  it("keeps updatedAt only when it is a string", () => {
    const resolved = resolveThemeEnvelope({
      activeId: "a",
      themes: [{ id: "a", name: "A", updatedAt: 12, config: {} }],
    });
    expect(resolved.envelope.themes[0].updatedAt).toBeUndefined();
  });
});

function themeItem(id: string): ThemeItem {
  return { id, name: id, config: createShippedUiConfig() };
}

function envelopeOf(ids: string[], activeId: string = ids[0]): ThemeEnvelope {
  return { activeId, themes: ids.map(themeItem) };
}

describe("copyThemeItem", () => {
  it("copies an item at 11 themes into the 12th slot", () => {
    const envelope = envelopeOf(Array.from({ length: 11 }, (_, index) => `t${index}`));
    const result = copyThemeItem(envelope, "t0");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.envelope.themes).toHaveLength(12);
    const copy = result.envelope.themes[11];
    expect(copy.id).toBe("t0-copy");
    expect(copy.name).toBe("t0 copy");
    expect(asJson(copy.config)).toBe(asJson(envelope.themes[0].config));
  });

  it("refuses the 13th item at the cap without touching the input", () => {
    const envelope = envelopeOf(
      Array.from({ length: THEME_ITEM_CAP }, (_, index) => `t${index}`),
    );
    const before = asJson(envelope);
    const result = copyThemeItem(envelope, "t0");
    expect(result).toEqual({ ok: false, reason: "cap" });
    expect(asJson(envelope)).toBe(before);
  });

  it("deep-clones the source config", () => {
    const envelope = envelopeOf(["default"]);
    const result = copyThemeItem(envelope, "default");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const source = envelope.themes[0];
    const copy = result.envelope.themes[1];
    expect(copy.config).not.toBe(source.config);
    expect(copy.config.palettes).not.toBe(source.config.palettes);

    copy.config.palettes.dark.bg = "#000000";
    copy.config.fontBody = 99;
    copy.name = "Mutated";

    expect(source.config.palettes.dark.bg).toBe(SHIPPED_PALETTES.dark.bg);
    expect(source.config.fontBody).toBe(UI_CONFIG_LIMITS.fontBody.fallback);
    expect(source.name).toBe("default");
  });

  it("skips an id that already exists", () => {
    const envelope = envelopeOf(["a", "a-copy"]);
    const result = copyThemeItem(envelope, "a");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.envelope.themes.map((item) => item.id)).toEqual([
      "a",
      "a-copy",
      "a-copy-2",
    ]);
  });

  it("reports a missing source", () => {
    expect(copyThemeItem(envelopeOf(["a"]), "gone")).toEqual({
      ok: false,
      reason: "missing-source",
    });
  });
});

describe("deleteThemeItem", () => {
  it("refuses to delete the last remaining item", () => {
    const envelope = envelopeOf(["only"]);
    const before = asJson(envelope);
    expect(deleteThemeItem(envelope, "only")).toEqual({ ok: false, reason: "last-item" });
    expect(asJson(envelope)).toBe(before);
  });

  it("refuses to delete the active item", () => {
    const envelope = envelopeOf(["a", "b"], "a");
    expect(deleteThemeItem(envelope, "a")).toEqual({ ok: false, reason: "active-item" });
  });

  it("deletes a non-active item and keeps the active id", () => {
    const envelope = envelopeOf(["a", "b"], "a");
    const result = deleteThemeItem(envelope, "b");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.envelope.activeId).toBe("a");
    expect(result.envelope.themes.map((item) => item.id)).toEqual(["a"]);
  });

  it("refuses to delete a missing item", () => {
    expect(deleteThemeItem(envelopeOf(["a", "b"]), "gone")).toEqual({
      ok: false,
      reason: "missing-item",
    });
  });
});
