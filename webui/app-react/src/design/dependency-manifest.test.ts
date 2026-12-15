// Dependency manifest gate (RM-6, ui-integration-remediation.md R4.2): every
// `dependencies` entry in `webui/package.json` is either imported by UI source
// or carries a whitelist entry whose owner phase is still open. The manifest is
// shared by the React tree and the Lit tree (`lit`, `@huggingface/transformers`),
// so both source trees count as consumers.
//
// The rule is a pure function so a fake package can prove the gate fails with
// no edit to `package.json`. Closing a phase without importing the package (or
// removing it) is the failure mode: `PHASE_STATE` is the single ledger. Test
// files are not scanned: a fixture string is not a consumer.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

export type PhaseState = "open" | "closed";

/** Owner phases named by the whitelist. Flip a phase to `closed` the day it lands. */
export const PHASE_STATE: Readonly<Record<string, PhaseState>> = {
  R0: "closed",
  R1: "closed",
  R2: "closed",
  R3: "closed",
  R4: "closed",
  P5: "open",
};

export interface ManifestWhitelistEntry {
  ownerPhase: string;
  /** The surface that will ship the package; required once the phase is close to landing. */
  surface?: string;
  reason?: string;
}

export type ManifestWhitelist = Readonly<Record<string, ManifestWhitelistEntry>>;

/** Installed packages with no import today. Each phase owns the import that retires its row. */
export const WHITELIST: ManifestWhitelist = {
  "mantine-datatable": {
    ownerPhase: "P5",
    reason:
      "no named consumer yet; present so any table-shaped surface imports it instead of hand-rolling a table; P5 close requires a real import or removal",
  },
  "@mantine/charts": { ownerPhase: "P5" },
  "@mantine/dates": { ownerPhase: "P5" },
  "@mantine/dropzone": { ownerPhase: "P5" },
  "@mantine/emoji": { ownerPhase: "P5" },
};

export interface ManifestViolation {
  package: string;
  message: string;
}

/** Bare specifier -> package root (`@scope/name/sub/path.css` -> `@scope/name`). */
export function packageOf(specifier: string): string {
  if (!specifier.startsWith("@")) return specifier.split("/")[0];
  return specifier.split("/").slice(0, 2).join("/");
}

const IMPORT_PATTERN = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["']([^"']+)["']/g;

/** Every package named by an import in the given sources; relative paths ignored. */
export function importedPackages(sources: readonly string[]): Set<string> {
  const packages = new Set<string>();
  for (const raw of sources) {
    const source = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    for (const match of source.matchAll(IMPORT_PATTERN)) {
      const specifier = match[1];
      if (specifier.startsWith(".") || specifier.startsWith("/")) continue;
      packages.add(packageOf(specifier));
    }
  }
  return packages;
}

/**
 * Pure rule: a dependency is owned by an import, or by an open-phase whitelist
 * entry. Closed phases, unknown phases, stale entries, and entries that no
 * longer need to exist are violations.
 */
export function checkManifest(
  dependencies: readonly string[],
  whitelist: ManifestWhitelist,
  phases: Readonly<Record<string, PhaseState>>,
  imported: ReadonlySet<string>,
): ManifestViolation[] {
  const violations: ManifestViolation[] = [];
  const installed = new Set(dependencies);

  for (const dependency of dependencies) {
    const entry = whitelist[dependency];
    if (imported.has(dependency)) {
      if (entry) {
        violations.push({
          package: dependency,
          message:
            "has an import and a whitelist entry: remove the entry, the import owns it now",
        });
      }
      continue;
    }
    if (!entry) {
      violations.push({
        package: dependency,
        message:
          "no import under app-react/src or app/src: either import the package, or add a whitelist entry naming the owner phase and the surface that will ship it",
      });
      continue;
    }
    const phase = phases[entry.ownerPhase];
    if (!phase) {
      violations.push({
        package: dependency,
        message: `ownerPhase "${entry.ownerPhase}" is not in the phase ledger: add the phase or import the package`,
      });
      continue;
    }
    if (phase === "closed") {
      violations.push({
        package: dependency,
        message: `ownerPhase "${entry.ownerPhase}" is closed: an entry without a surface is only valid while its owner phase is open, and closing the owner forces a real import or removal of the entry`,
      });
    }
  }

  for (const dependency of Object.keys(whitelist)) {
    if (!installed.has(dependency)) {
      violations.push({
        package: dependency,
        message: "whitelisted but not a dependency: remove the entry",
      });
    }
  }

  return violations;
}

function findWebuiRoot(): string {
  let dir = [join(process.cwd(), "src"), join(process.cwd(), "app-react", "src")].find(
    (candidate) => existsSync(candidate),
  ) as string;
  for (;;) {
    const candidate = join(dir, "package.json");
    if (existsSync(candidate) && readFileSync(candidate, "utf8").includes('"chronicles-webui"')) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) throw new Error("webui/package.json not found");
    dir = parent;
  }
}

function collectSources(dir: string, files: string[] = []): string[] {
  if (!existsSync(dir)) return files;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectSources(full, files);
    } else if (
      /\.(ts|tsx)$/.test(entry.name) &&
      !entry.name.endsWith(".d.ts") &&
      !/\.test\.(ts|tsx)$/.test(entry.name)
    ) {
      files.push(full);
    }
  }
  return files;
}

const WEBUI_ROOT = findWebuiRoot();
const manifest = JSON.parse(readFileSync(join(WEBUI_ROOT, "package.json"), "utf8")) as {
  dependencies: Record<string, string>;
};
const DEPENDENCIES = Object.keys(manifest.dependencies);
const SOURCES = [
  ...collectSources(join(WEBUI_ROOT, "app-react", "src")),
  ...collectSources(join(WEBUI_ROOT, "app", "src")),
].map((file) => readFileSync(file, "utf8"));
const IMPORTED = importedPackages(SOURCES);

describe("dependency manifest", () => {
  it("passes for the real manifest: every dependency is imported or owned", () => {
    expect(checkManifest(DEPENDENCIES, WHITELIST, PHASE_STATE, IMPORTED)).toEqual([]);
  });

  it("keeps the phase ledger aligned with the plan (R0-R4 closed, P5 open)", () => {
    expect(PHASE_STATE).toEqual({
      R0: "closed",
      R1: "closed",
      R2: "closed",
      R3: "closed",
      R4: "closed",
      P5: "open",
    });
  });

  it("names every unimported dependency in the whitelist", () => {
    const unimported = DEPENDENCIES.filter((dependency) => !IMPORTED.has(dependency));
    expect(unimported.sort()).toEqual(Object.keys(WHITELIST).sort());
  });

  it("fails a package with no import and no whitelist entry", () => {
    const violations = checkManifest(["brand-new-table"], {}, PHASE_STATE, new Set());
    expect(violations).toHaveLength(1);
    expect(violations[0].package).toBe("brand-new-table");
    expect(violations[0].message).toContain("import the package");
    expect(violations[0].message).toContain("surface");
  });

  it("accepts an unimported package owned by an open phase", () => {
    const violations = checkManifest(
      ["brand-new-table"],
      { "brand-new-table": { ownerPhase: "P5", surface: "diagnostics" } },
      PHASE_STATE,
      new Set(),
    );
    expect(violations).toEqual([]);
  });

  it("fails a whitelist entry whose owner phase is closed", () => {
    const violations = checkManifest(
      ["brand-new-table"],
      { "brand-new-table": { ownerPhase: "R4", reason: "leftover" } },
      PHASE_STATE,
      new Set(),
    );
    expect(violations).toHaveLength(1);
    expect(violations[0].message).toContain('"R4" is closed');
    expect(violations[0].message).toContain("real import or removal");
  });

  it("fails an unknown owner phase", () => {
    const violations = checkManifest(
      ["brand-new-table"],
      { "brand-new-table": { ownerPhase: "P9" } },
      PHASE_STATE,
      new Set(),
    );
    expect(violations.map((violation) => violation.message)).toEqual([
      'ownerPhase "P9" is not in the phase ledger: add the phase or import the package',
    ]);
  });

  it("fails a stale whitelist entry and a redundant one", () => {
    const stale = checkManifest(
      ["real"],
      { ghost: { ownerPhase: "P5" } },
      PHASE_STATE,
      new Set(["real"]),
    );
    expect(stale.map((violation) => violation.package)).toEqual(["ghost"]);

    const redundant = checkManifest(
      ["real"],
      { real: { ownerPhase: "P5" } },
      PHASE_STATE,
      new Set(["real"]),
    );
    expect(redundant.map((violation) => violation.message)[0]).toContain("remove the entry");
  });

  it("reads static, dynamic, type-only, and stylesheet imports; ignores relative paths", () => {
    const packages = importedPackages([
      'import "@mantine/core/styles.layer.css";',
      'import { Area } from "@mantine/charts";',
      'import type { DateValue } from "@mantine/dates";',
      'const mod = await import("@mantine/dropzone");',
      'import "./design/tokens.css";',
      "// import \"commented-out-package\";",
      '/* import "block-commented-package"; */',
    ]);
    expect([...packages].sort()).toEqual(
      ["@mantine/charts", "@mantine/core", "@mantine/dates", "@mantine/dropzone"].sort(),
    );
  });
});
