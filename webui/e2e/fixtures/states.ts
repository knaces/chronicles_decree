// Persistent-only state fixture (ui-foundation.md Phase 0): global fixtures are
// immutable templates, and transient states never live here. The loader throws
// on a transient key or value instead of letting a snapshot rot silently.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface StateRow {
  namespace: string;
  key: string;
  value: unknown;
}

/** `layout/shell` shape (ui-state-store.md 6); only `wide.left` varies per worker. */
export interface LayoutShellValue {
  lastClass: string;
  wide: { left: number; right: number };
}

const TEMPLATE_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  "templates",
  "states.json",
);

const TRANSIENT = /(pending|streaming|running|saving)/i;

/** Returns the offending path when a key or string value names a transient state. */
export function findTransient(value: unknown, trail: string): string | null {
  if (typeof value === "string") return TRANSIENT.test(value) ? trail : null;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const hit = findTransient(value[i], `${trail}[${i}]`);
      if (hit) return hit;
    }
    return null;
  }
  if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      if (TRANSIENT.test(key)) return `${trail}.${key}`;
      const hit = findTransient(child, `${trail}.${key}`);
      if (hit) return hit;
    }
  }
  return null;
}

function assertRow(raw: unknown, index: number): StateRow {
  if (typeof raw !== "object" || raw === null) {
    throw new Error(`e2e states: row ${index} is not an object`);
  }
  const row = raw as Record<string, unknown>;
  if (typeof row.namespace !== "string" || typeof row.key !== "string") {
    throw new Error(`e2e states: row ${index} needs string namespace and key`);
  }
  if (!("value" in row)) {
    throw new Error(`e2e states: row ${index} (${row.namespace}/${row.key}) has no value`);
  }
  return { namespace: row.namespace, key: row.key, value: row.value };
}

/** Deep clone of the template, after rejecting any transient state. */
export function validatePersistentOnly(rows: StateRow[]): StateRow[] {
  const cloned = structuredClone(rows);
  for (const row of cloned) {
    const address = `${row.namespace}/${row.key}`;
    const hit = findTransient(row.key, address) ?? findTransient(row.value, address);
    if (hit) {
      throw new Error(
        `e2e states: transient state "${hit}" is not a fixture; ` +
          "transient states are driven through the mock provider (I-35)",
      );
    }
  }
  return cloned;
}

export function loadStates(): StateRow[] {
  const parsed: unknown = JSON.parse(readFileSync(TEMPLATE_PATH, "utf8"));
  if (!Array.isArray(parsed)) {
    throw new Error(`e2e states: ${TEMPLATE_PATH} must contain an array of rows`);
  }
  return validatePersistentOnly(parsed.map(assertRow));
}

/** The per-worker `layout/shell` value; the shifted `left` marks this worker. */
export function layoutShellValue(index: number): LayoutShellValue {
  return { lastClass: "wide", wide: { left: 260 + index, right: 300 } };
}
