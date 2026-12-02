// @vitest-environment node
import { readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, normalize, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Folder taxonomy contract: state owns route/window types, component folders
// own their surfaces, and no component import cycle can return.
const SRC = fileURLToPath(new URL("../", import.meta.url));
const COMPONENTS = join(SRC, "components");
const STATE = join(SRC, "state");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (entry.endsWith(".ts") && !entry.endsWith(".test.ts")) out.push(full);
  }
  return out;
}

function sourceFiles(root: string): string[] {
  return walk(root).map((file) => normalize(file));
}

function importSpecifiers(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const specs: string[] = [];
  for (const match of text.matchAll(/(?:from|import)\s*\(?\s*["'](\.[^"']+)["']/g)) {
    specs.push(match[1]);
  }
  return specs;
}

function resolveImport(file: string, spec: string, known: Set<string>): string | null {
  const target = resolve(dirname(file), spec);
  for (const candidate of [target + ".ts", join(target, "index.ts"), target]) {
    const normalized = normalize(candidate);
    if (known.has(normalized)) return normalized;
  }
  return null;
}

function dependencyGraph(files: string[]): Map<string, string[]> {
  const known = new Set(files);
  const graph = new Map<string, string[]>();
  for (const file of files) {
    const deps = importSpecifiers(file)
      .map((spec) => resolveImport(file, spec, known))
      .filter((dep): dep is string => dep !== null);
    graph.set(file, deps);
  }
  return graph;
}

describe("component folder taxonomy", () => {
  it("keeps state independent of components", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(STATE)) {
      for (const spec of importSpecifiers(file)) {
        if (spec.includes("/components/") || spec.includes("\\components\\")) {
          offenders.push(`${relative(SRC, file)} -> ${spec}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("keeps settings screens named settings.ts or settings-*", () => {
    const settingsDir = join(COMPONENTS, "settings");
    const offenders: string[] = [];
    for (const file of sourceFiles(settingsDir)) {
      const text = readFileSync(file, "utf8");
      if (!text.includes("customElements.define")) continue;
      const name = basename(file);
      // Shared editors used by settings and library screens stay in the folder
      // that owns their surface; only screen modules take the settings-* prefix.
      if (
        name === "settings.ts" ||
        name === "payload-viewer.ts" ||
        name === "regex-rules-editor.ts" ||
        name.startsWith("settings-")
      ) {
        continue;
      }
      offenders.push(relative(COMPONENTS, file));
    }
    expect(offenders).toEqual([]);
  });

  it("has no component import cycle", () => {
    const files = sourceFiles(COMPONENTS);
    const known = new Set(files);
    const graph = dependencyGraph(files);
    const visited = new Set<string>();
    const visiting = new Set<string>();
    const stack: string[] = [];

    const visit = (file: string): void => {
      if (visiting.has(file)) {
        const start = stack.indexOf(file);
        const cycle = [...stack.slice(start), file].map((entry) => relative(COMPONENTS, entry));
        throw new Error(`component import cycle: ${cycle.join(" -> ")}`);
      }
      if (visited.has(file)) return;
      visiting.add(file);
      stack.push(file);
      for (const dep of graph.get(file) ?? []) {
        if (known.has(dep)) visit(dep);
      }
      stack.pop();
      visiting.delete(file);
      visited.add(file);
    };

    expect(() => {
      for (const file of files) visit(file);
    }).not.toThrow();
  });
});
