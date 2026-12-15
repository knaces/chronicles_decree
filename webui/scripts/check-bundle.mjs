#!/usr/bin/env node
// P-5 bundle gate (ui-cutover.md 9.1 P-5, 9.2; ui-foundation.md 5.3 budget of
// record). Reads the emitted UI folder's `index.html`, resolves its entry
// script, gzips every emitted `.js` deterministically, prints a table, and
// exits non-zero on any cap. Caps are absolute: no ratio, no baseline.
//
//   node scripts/check-bundle.mjs            # default -> webui/default
//   node scripts/check-bundle.mjs react      # pre-cutover React build
//   node scripts/check-bundle.mjs <abs/path> # any emitted folder
//
// Gzip KB is 1000-byte KB (the recorded Lit/React figures use that base);
// folder MB is 1024-byte MB.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const WEBUI_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const KB = 1000;
const MB = 1024 * 1024;

const CAPS = {
  entryGzip: 380 * KB,
  lazyGzip: 250 * KB,
  allJsGzip: 900 * KB,
  folderBytes: 45 * MB,
};

function kb(bytes) {
  return (bytes / KB).toFixed(2);
}

function mb(bytes) {
  return (bytes / MB).toFixed(2);
}

function resolveFolder(arg) {
  const raw = arg.trim();
  const rootRelative = isAbsolute(raw) || raw.includes("/") || raw.includes(sep);
  const base = rootRelative ? resolve(WEBUI_ROOT, raw) : join(WEBUI_ROOT, raw);
  return base;
}

function walk(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walk(full));
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

function attr(tag, name) {
  const match = tag.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i"));
  return match ? (match[2] ?? match[3] ?? "") : "";
}

/** The entry `<script src>`: the module script, else the first script with a src. */
function entrySrc(html) {
  const tags = [...html.matchAll(/<script\b[^>]*>/gi)].map((match) => match[0]);
  const withSrc = tags.filter((tag) => attr(tag, "src").length > 0);
  const module = withSrc.find((tag) => attr(tag, "type").toLowerCase() === "module");
  return attr(module ?? withSrc[0] ?? "", "src");
}

/** Maps an emitted `src` (absolute or base-prefixed) back onto a folder file. */
function resolveEmitted(folder, src) {
  const clean = src.split(/[?#]/)[0];
  const parts = clean.replace(/^\/+/, "").split("/").filter(Boolean);
  const candidates = [join(folder, ...parts)];
  if (parts.length > 1) candidates.push(join(folder, ...parts.slice(1)));
  return (
    candidates.find((path) => existsSync(path) && statSync(path).isFile()) ?? null
  );
}

const failures = [];

function check(ok, label, detail) {
  if (!ok) failures.push(`${label}${detail ? `: ${detail}` : ""}`);
  console.log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? `: ${detail}` : ""}`);
  return ok;
}

function main() {
  const folderArg = process.argv[2] ?? "default";
  const folder = resolveFolder(folderArg);
  console.log(`check-bundle: ${folder}`);
  console.log(
    `caps: entry <= ${kb(CAPS.entryGzip)} KB gzip, lazy <= ${kb(CAPS.lazyGzip)} KB gzip, ` +
      `all JS <= ${kb(CAPS.allJsGzip)} KB gzip, folder <= ${mb(CAPS.folderBytes)} MB`,
  );

  if (!existsSync(folder) || !statSync(folder).isDirectory()) {
    check(false, "emitted UI folder exists", folder);
    return;
  }
  const index = join(folder, "index.html");
  if (!existsSync(index)) {
    check(false, "index.html exists", index);
    return;
  }

  const src = entrySrc(readFileSync(index, "utf8"));
  const entry = src ? resolveEmitted(folder, src) : null;
  const resolved = check(
    Boolean(entry),
    "entry script resolves to an emitted file",
    src || "no script src in index.html",
  );
  if (!resolved) return;

  const files = walk(folder);
  const allBytes = files.reduce((sum, file) => sum + statSync(file).size, 0);
  const js = files
    .filter((file) => file.endsWith(".js"))
    .map((file) => {
      const raw = readFileSync(file);
      const gzip = gzipSync(raw).length;
      return {
        file,
        label: relative(folder, file).split(sep).join("/"),
        raw: raw.length,
        gzip,
        entry: file === entry,
      };
    })
    .sort((a, b) => b.gzip - a.gzip);
  const entryRow = js.find((row) => row.entry);

  const width = Math.max(4, ...js.map((row) => row.label.length));
  console.log("");
  console.log(
    `${"class".padEnd(6)} ${"file".padEnd(width)} ${"raw bytes".padStart(10)} ` +
      `${"gzip bytes".padStart(10)} ${"gzip KB".padStart(9)}`,
  );
  for (const row of js) {
    console.log(
      `${(row.entry ? "entry" : "lazy").padEnd(6)} ${row.label.padEnd(width)} ` +
        `${String(row.raw).padStart(10)} ${String(row.gzip).padStart(10)} ${kb(row.gzip).padStart(9)}`,
    );
  }

  const over = js.filter((row) => row.gzip > (row.entry ? CAPS.entryGzip : CAPS.lazyGzip));
  for (const row of over) {
    const cap = row.entry ? CAPS.entryGzip : CAPS.lazyGzip;
    check(
      false,
      `${row.entry ? "entry chunk" : "lazy chunk"} <= ${kb(cap)} KB gzip (${row.label})`,
      `${kb(row.gzip)} KB`,
    );
  }
  if (over.length === 0) {
    check(
      true,
      "every JS chunk within its gzip cap",
      `entry <= ${kb(CAPS.entryGzip)} KB, lazy <= ${kb(CAPS.lazyGzip)} KB, ${js.length} chunk(s)`,
    );
  }

  const allJs = js.reduce((sum, row) => sum + row.gzip, 0);
  check(
    allJs <= CAPS.allJsGzip,
    `all JS <= ${kb(CAPS.allJsGzip)} KB gzip`,
    `${kb(allJs)} KB across ${js.length} file(s)`,
  );
  check(
    allBytes <= CAPS.folderBytes,
    `folder <= ${mb(CAPS.folderBytes)} MB`,
    `${mb(allBytes)} MB raw`,
  );

  if (entryRow) {
    console.log(
      `entry ${entryRow.label}: ${kb(entryRow.gzip)} KB gzip / ${kb(entryRow.raw)} KB raw`,
    );
  }
  console.log(`${failures.length === 0 ? "PASS" : "FAIL"} check-bundle ${folderArg}`);
}

main();
process.exitCode = failures.length === 0 ? 0 : 1;
