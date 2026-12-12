import { describe, expect, it } from "vitest";
import {
  CUSTOM_CSS_POLICY_CAP,
  applyCustomCss,
  customCssWithinCap,
  sanitizeCustomCss,
} from "./custom-css";

const BANNED_CASES: Array<[string, string]> = [
  ["@import", '@import url("https://cdn.example.com/a.css");'],
  ["@namespace", "@namespace svg url(http://www.w3.org/2000/svg);"],
  ["expression(", ".x { width: expression(document.body.clientWidth); }"],
  ["javascript:", ".x { background: url(javascript:alert(1)); }"],
  ["-moz-binding", ".x { -moz-binding: url(#default#time2); }"],
  ["behavior:", ".x { behavior: url(#default#time2); }"],
];

function fakeDoc() {
  const nodes = new Map<string, { id: string; textContent: string; remove(): void }>();
  const doc = {
    head: {
      appendChild(node: { id: string }) {
        nodes.set(node.id, node as { id: string; textContent: string; remove(): void });
      },
    },
    createElement() {
      return {
        id: "",
        textContent: "",
        remove() {
          nodes.delete(this.id);
        },
      };
    },
    getElementById(id: string) {
      return nodes.get(id) ?? null;
    },
    documentElement: {
      setAttribute() {},
      removeAttribute() {},
    },
  };
  return {
    doc: doc as unknown as Document,
    text: (id: string) => nodes.get(id)?.textContent,
  };
}

describe("sanitizeCustomCss", () => {
  for (const [token, rule] of BANNED_CASES) {
    it(`drops the rule carrying ${token} and counts it`, () => {
      const result = sanitizeCustomCss(`.keep { color: red; }\n${rule}\n.also { color: blue; }`);
      expect(result.blocked).toContain(token);
      expect(result.css).toContain(".keep");
      expect(result.css).toContain(".also");
      expect(result.css.toLowerCase()).not.toContain(token.toLowerCase());
    });
  }

  it("keeps url(#id) and same-origin url() untouched", () => {
    const css = ".a { fill: url(#gradient); background: url(/img/a.png); }";
    const result = sanitizeCustomCss(css);
    expect(result.css).toBe(css);
    expect(result.blocked).toEqual([]);
    expect(result.externalRefs).toEqual([]);
  });

  it("counts external hosts without blocking them", () => {
    const css = [
      ".a { background: url(https://cdn.example.com/a.png); }",
      ".b { mask: url('//cdn.example.com/b.svg'); }",
      ".c { background: url(/local.png); }",
    ].join("\n");
    const result = sanitizeCustomCss(css);
    expect(result.blocked).toEqual([]);
    expect(result.externalRefs).toHaveLength(2);
    expect(result.css).toContain("cdn.example.com");
  });

  it("drops a whole nested block when the banned token sits inside it", () => {
    const css =
      "@media (min-width: 700px) { .a { width: expression(1); } }\n.b { color: red; }";
    const result = sanitizeCustomCss(css);
    expect(result.blocked).toEqual(["expression("]);
    expect(result.css).not.toContain("@media");
    expect(result.css).toContain(".b");
  });

  it("matches banned tokens case-insensitively", () => {
    const result = sanitizeCustomCss('@IMPORT url("https://x.example/a.css");.a{color:red}');
    expect(result.blocked).toEqual(["@import"]);
    expect(result.css).toContain(".a");
  });

  it("counts a rule once when it carries two banned tokens", () => {
    const css =
      '@media (min-width: 700px) { @import url("https://cdn.example.com/a.css"); ' +
      ".a { background: url(javascript:alert(1)); } }";
    const result = sanitizeCustomCss(css);
    expect(result.blocked).toHaveLength(1);
    expect(result.blocked[0]).toBe("@import");
    expect(result.css).toBe("");
  });

  it("counts each dropped rule separately", () => {
    const css = [
      '@import url("https://cdn.example.com/a.css");',
      ".x { background: url(javascript:alert(1)); }",
      ".keep { color: red; }",
    ].join("\n");
    const result = sanitizeCustomCss(css);
    expect(result.blocked).toEqual(["@import", "javascript:"]);
    expect(result.css).toContain(".keep");
  });

  it("treats a nested block as one top-level rule", () => {
    const css = "@media (min-width: 700px) { .a { color: red; } .b { color: blue; } }";
    const result = sanitizeCustomCss(css);
    expect(result.blocked).toEqual([]);
    expect(result.css).toBe(css);
  });

  it("returns an empty result for empty input", () => {
    expect(sanitizeCustomCss("")).toEqual({ css: "", blocked: [], externalRefs: [] });
    expect(sanitizeCustomCss("   \n  ")).toEqual({ css: "", blocked: [], externalRefs: [] });
  });
});

describe("applyCustomCss", () => {
  it("wraps the sanitized css in the ui-overrides layer", () => {
    const { doc, text } = fakeDoc();
    applyCustomCss(".a { color: red; }", { doc });
    expect(text("ui-custom")).toBe("@layer ui-overrides {\n.a { color: red; }\n}");
  });

  it("empties the element under safe mode but keeps it", () => {
    const { doc, text } = fakeDoc();
    applyCustomCss(".a { color: red; }", { doc });
    applyCustomCss(".a { color: red; }", { doc, safeMode: true });
    expect(text("ui-custom")).toBe("");
  });

  it("keeps the element when the sanitized css is empty", () => {
    const { doc, text } = fakeDoc();
    applyCustomCss('@import url("https://cdn.example.com/a.css");', { doc });
    expect(text("ui-custom")).toBe("");
  });
});

describe("customCssWithinCap", () => {
  it("is inclusive at the policy cap", () => {
    expect(CUSTOM_CSS_POLICY_CAP).toBe(20480);
    expect(customCssWithinCap("a".repeat(CUSTOM_CSS_POLICY_CAP))).toBe(true);
    expect(customCssWithinCap("a".repeat(CUSTOM_CSS_POLICY_CAP + 1))).toBe(false);
  });

  it("counts bytes, not code units", () => {
    expect(customCssWithinCap("é".repeat(10240), 20480)).toBe(true);
    expect(customCssWithinCap("é".repeat(10241), 20480)).toBe(false);
  });

  it("accepts a custom maximum", () => {
    expect(customCssWithinCap("abcd", 4)).toBe(true);
    expect(customCssWithinCap("abcde", 4)).toBe(false);
  });
});
