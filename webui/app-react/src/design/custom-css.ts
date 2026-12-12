// Custom CSS policy (ui-foundation.md 6.6). The user stylesheet is one more
// author layer, never a host: it lives in `ui-overrides`, is sanitized per
// top-level rule, and is emptied (element kept) under `prefs/safeMode`.

export const CUSTOM_CSS_POLICY_CAP = 20480;

export const UI_CUSTOM_STYLE_ID = "ui-custom";

/** Tokens that drop the whole top-level rule/statement that contains them. */
const BANNED_TOKENS = [
  "@import",
  "@namespace",
  "expression(",
  "javascript:",
  "-moz-binding",
  "behavior:",
] as const;

/** External host in `url()`, absolute or protocol-relative; same-origin stays. */
const EXTERNAL_URL_PATTERN = /url\(\s*['"]?\s*(?:https?:)?\/\/[^)]*/gi;

export interface SanitizedCss {
  css: string;
  /** One entry per dropped top-level rule: that rule's first banned token. */
  blocked: string[];
  externalRefs: string[];
}

export interface ApplyCustomCssOptions {
  safeMode?: boolean;
  doc?: Document;
}

/**
 * Splits into top-level rules/statements. Braces, strings, and comments are
 * tracked so a nested `{ ... }` block stays one chunk; `;` at depth 0 ends a
 * statement (`@import ...;`).
 */
function topLevelChunks(css: string): string[] {
  const chunks: string[] = [];
  let depth = 0;
  let start = 0;
  let index = 0;
  let inComment = false;
  let quote = "";
  while (index < css.length) {
    const char = css[index];
    if (inComment) {
      if (char === "*" && css[index + 1] === "/") {
        inComment = false;
        index += 2;
        continue;
      }
      index += 1;
      continue;
    }
    if (quote !== "") {
      if (char === "\\") {
        index += 2;
        continue;
      }
      if (char === quote) quote = "";
      index += 1;
      continue;
    }
    if (char === "/" && css[index + 1] === "*") {
      inComment = true;
      index += 2;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      index += 1;
      continue;
    }
    if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth <= 0) {
        depth = 0;
        chunks.push(css.slice(start, index + 1));
        start = index + 1;
      }
    } else if (char === ";" && depth === 0) {
      chunks.push(css.slice(start, index + 1));
      start = index + 1;
    }
    index += 1;
  }
  if (start < css.length) chunks.push(css.slice(start));
  return chunks;
}

export function sanitizeCustomCss(css: string): SanitizedCss {
  const blocked: string[] = [];
  const kept: string[] = [];
  for (const chunk of topLevelChunks(css)) {
    const lower = chunk.toLowerCase();
    const hits = BANNED_TOKENS.filter((token) => lower.includes(token));
    if (hits.length > 0) {
      // One entry per dropped rule, not per hit: two banned tokens in one rule
      // would otherwise inflate the count.
      blocked.push(hits[0]);
      continue;
    }
    kept.push(chunk);
  }
  const sanitized = kept.join("").trim();
  const externalRefs: string[] = [];
  for (const match of sanitized.matchAll(EXTERNAL_URL_PATTERN)) {
    externalRefs.push(match[0]);
  }
  return { css: sanitized, blocked, externalRefs };
}

export function customCssWithinCap(css: string, maxBytes = CUSTOM_CSS_POLICY_CAP): boolean {
  return new TextEncoder().encode(css).length <= maxBytes;
}

/** Writes `<style id="ui-custom">`; the element is kept even when emptied. */
export function applyCustomCss(
  css: string,
  options: ApplyCustomCssOptions = {},
): void {
  const doc = options.doc ?? document;
  let style = doc.getElementById(UI_CUSTOM_STYLE_ID) as HTMLStyleElement | null;
  if (!style) {
    style = doc.createElement("style");
    style.id = UI_CUSTOM_STYLE_ID;
    doc.head.appendChild(style);
  }
  if (options.safeMode === true) {
    style.textContent = "";
    return;
  }
  const sanitized = sanitizeCustomCss(css).css;
  style.textContent = sanitized === "" ? "" : `@layer ui-overrides {\n${sanitized}\n}`;
}
