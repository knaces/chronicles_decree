// Block-vs-inline and language detection for the lazy code-block bridge
// (ui-design-spec.md 0.1; ui-foundation.md 311). The markdown renderer only
// supplies `className` (a `language-*` class on fenced blocks) and `children`,
// so classification is derived from those two values alone.

import { describe, expect, it } from "vitest";
import { codeLanguage, isBlockCode } from "./code-block";

describe("codeLanguage", () => {
  it("extracts the language from a language-* class", () => {
    expect(codeLanguage("language-ts")).toBe("ts");
    expect(codeLanguage("language-json")).toBe("json");
  });

  it("finds the language among several classes", () => {
    expect(codeLanguage("foo language-ts bar")).toBe("ts");
  });

  it("reports no language for an absent or unrelated class", () => {
    expect(codeLanguage(undefined)).toBeUndefined();
    expect(codeLanguage("hljs")).toBeUndefined();
  });
});

describe("isBlockCode", () => {
  it("treats a fenced block with a language as block code", () => {
    expect(isBlockCode("language-ts", "const answer = 42\n")).toBe(true);
  });

  it("treats an unlabelled fence body as block code", () => {
    expect(isBlockCode(undefined, "plain\nlines\n")).toBe(true);
  });

  it("treats an indented block as block code", () => {
    expect(isBlockCode(undefined, "indented\n")).toBe(true);
  });

  it("treats inline code as inline", () => {
    expect(isBlockCode(undefined, "value")).toBe(false);
  });

  it("treats an empty fenced body as block code", () => {
    expect(isBlockCode("language-ts", "")).toBe(true);
  });

  it("lets a language class win on one line without a newline", () => {
    expect(isBlockCode("language-json", '{"a":1}')).toBe(true);
  });
});
