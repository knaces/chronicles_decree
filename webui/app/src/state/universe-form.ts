// Universe editor helpers: JSON array parsing and cross-section name
// validation used by the structured form / advanced JSON modes.

/**
 * Rewrites <<< ... >>> text blocks into JSON string literals. Mirrors
 * jsonc.Expand: delimiters inside quoted strings and comments stay
 * literal, and the first >>> terminates a block.
 */
export function expandDelimiters(text: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') {
      inString = true;
      out += c;
      continue;
    }
    if (text.startsWith("<<<", i)) {
      const end = text.indexOf(">>>", i + 3);
      if (end < 0) throw new Error("unterminated <<< delimiter");
      out += JSON.stringify(text.slice(i + 3, end));
      i = end + 2; // the loop increment moves past the closing >>>
      continue;
    }
    if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
      continue;
    }
    if (c === "/" && text[i + 1] === "*") {
      i += 2;
      while (i + 1 < text.length && !(text[i] === "*" && text[i + 1] === "/")) {
        if (text[i] === "\n") out += "\n";
        i++;
      }
      i++; // skip the closing '/'
      continue;
    }
    out += c;
  }
  return out;
}

export function parseJsonArray(text: string, label: string): unknown[] {
  if (!text.trim()) return [];
  let expanded: string;
  try {
    expanded = expandDelimiters(text);
  } catch (err) {
    throw new Error(`${label}: ${err instanceof Error ? err.message : String(err)}`);
  }
  let value: unknown;
  try {
    value = JSON.parse(expanded);
  } catch {
    throw new Error(`${label}: invalid JSON`);
  }
  if (!Array.isArray(value)) {
    throw new Error(`${label}: expected a JSON array`);
  }
  return value;
}

/** Rejects empty and duplicate names across all three arrays. */
export function validateCardNames(
  instructions: { name?: string }[],
  postInstructions: { name?: string }[],
  scenarios: { name?: string }[],
): string | null {
  const seen = new Map<string, string>();
  const groups: [string, { name?: string }[]][] = [
    ["instruction", instructions],
    ["post instruction", postInstructions],
    ["scenario", scenarios],
  ];
  for (const [label, list] of groups) {
    for (const item of list) {
      const name = (item.name ?? "").trim();
      if (!name) return `${label} name is required`;
      const previous = seen.get(name);
      if (previous) {
        return `duplicate name "${name}" (${previous} and ${label})`;
      }
      seen.set(name, label);
    }
  }
  return null;
}
