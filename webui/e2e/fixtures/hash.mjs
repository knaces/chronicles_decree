// Shared fixture fingerprint (ui-cutover.md 7.2): a deterministic
// FIXTURE_SHA256 manifest over the committed dbtool backup fixtures, consumed
// by build.ts and the Playwright global setup. Plain ESM so both the Node
// type-stripped build script and the Playwright TS loader can import it.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

export const FIXTURE_NAMES = ["base", "bulk", "states", "cutover"];
export const FIXTURE_HASH_FILE = "FIXTURE_SHA256";

function toPosix(path) {
  return path.split(sep).join("/");
}

function listFiles(root, dir, out) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const info = statSync(full);
    if (info.isDirectory()) {
      listFiles(root, full, out);
    } else if (info.isFile()) {
      out.push(toPosix(relative(root, full)));
    }
  }
}

/** Every committed fixture file covered by FIXTURE_SHA256, sorted by path. */
export function collectFixtureFiles(fixturesDir) {
  const files = [];
  for (const name of FIXTURE_NAMES) {
    const dir = join(fixturesDir, name);
    if (existsSync(dir)) listFiles(fixturesDir, dir, files);
    const meta = `${name}.meta.json`;
    if (existsSync(join(fixturesDir, meta))) files.push(meta);
  }
  return files.sort();
}

export function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** The deterministic manifest text (LF, sorted, `sha  path` lines). */
export function buildFixtureHashText(fixturesDir) {
  const lines = collectFixtureFiles(fixturesDir).map(
    (path) => `${sha256File(join(fixturesDir, path))}  ${path}`,
  );
  return lines.length > 0 ? `${lines.join("\n")}\n` : "";
}

export function writeFixtureHash(fixturesDir) {
  const text = buildFixtureHashText(fixturesDir);
  writeFileSync(join(fixturesDir, FIXTURE_HASH_FILE), text, "utf8");
  return text;
}

/** Recomputes every listed hash and rejects missing, extra, or changed files. */
export function verifyFixtureHash(fixturesDir) {
  const hashPath = join(fixturesDir, FIXTURE_HASH_FILE);
  if (!existsSync(hashPath)) {
    return { ok: false, errors: [`missing ${FIXTURE_HASH_FILE}`], files: 0 };
  }
  const errors = [];
  const expected = new Map();
  const lines = readFileSync(hashPath, "utf8").split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === "") continue;
    const match = /^([0-9a-f]{64})  (.+)$/.exec(line);
    if (!match) {
      errors.push(`line ${i + 1}: malformed manifest line`);
      continue;
    }
    expected.set(match[2], match[1]);
  }
  if (expected.size === 0) errors.push("manifest lists no files");
  const actualFiles = collectFixtureFiles(fixturesDir);
  const actualSet = new Set(actualFiles);
  for (const [path, want] of expected) {
    if (!actualSet.has(path)) {
      errors.push(`missing ${path}`);
      continue;
    }
    const got = sha256File(join(fixturesDir, path));
    if (got !== want) errors.push(`hash mismatch ${path}`);
  }
  for (const path of actualFiles) {
    if (!expected.has(path)) errors.push(`unlisted file ${path}`);
  }
  return { ok: errors.length === 0, errors, files: expected.size };
}
