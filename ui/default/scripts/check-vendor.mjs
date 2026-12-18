#!/usr/bin/env node
// Vendor-first primitive guard for ui/default (blueprint section 7).
//
// Flags hand-rolled primitives that the vendor-first rule replaces with
// OpenVue components:
//   - raw <details>/<summary> disclosures (use Accordion/Panel/Fieldset)
//   - raw <select> (use Select/MultiSelect)
//   - raw <textarea> and <input> (including raw file inputs; use Textarea/InputText/Password/Checkbox/FileUpload)
//   - hand-rolled role="listbox" markup outside allowlisted intentional cases
//
// Intentional exceptions live in scripts/vendor-allowlist.json:
//   { "rules": [{ "file": "src/...", "patterns": ["<pattern label>"], "reason": "..." }] }
// Missing reasons, extra patterns, or stale files fail. Exits 1 on violations.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const srcRoot = join(projectRoot, 'src');
const allowlistPath = join(projectRoot, 'scripts', 'vendor-allowlist.json');

const TEST_PATH_RE = /(^|\/)__tests__(\/|$)|\.(test|spec)\.[cm]?[jt]sx?$/;

const PATTERNS = [
  { id: 'raw-details', re: /<details\b/g, message: 'raw <details> disclosure; use Accordion/Panel/Fieldset' },
  { id: 'raw-summary', re: /<summary\b/g, message: 'raw <summary> disclosure; use Accordion/Panel/Fieldset' },
  { id: 'raw-select', re: /<select\b/g, message: 'raw <select>; use vendor Select/MultiSelect' },
  { id: 'raw-textarea', re: /<textarea\b/g, message: 'raw <textarea>; use vendor Textarea' },
  { id: 'raw-input', re: /<input\b/g, message: 'raw <input> (including file inputs); use vendor InputText/Password/Checkbox/FileUpload' },
  { id: 'hand-rolled-listbox', re: /role\s*=\s*["']listbox["']/g, message: 'hand-rolled role="listbox"; use vendor Listbox or allowlist intentionally' },
];

function walk(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile() && entry.name.toLowerCase().endsWith('.vue')) out.push(full);
  }
  return out;
}

function lineAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) {
    if (text[i] === '\n') line++;
  }
  return line;
}

const errors = [];

let allowlistRaw;
try {
  allowlistRaw = readFileSync(allowlistPath, 'utf8');
} catch {
  console.error('check-vendor: missing scripts/vendor-allowlist.json');
  process.exit(1);
}

let allowlist;
try {
  allowlist = JSON.parse(allowlistRaw);
} catch (error) {
  console.error(`check-vendor: vendor-allowlist.json is not valid JSON: ${error.message}`);
  process.exit(1);
}

const allowed = new Map();
const rules = Array.isArray(allowlist?.rules) ? allowlist.rules : null;
if (!rules) {
  console.error('check-vendor: vendor-allowlist.json must contain a "rules" array');
  process.exit(1);
}

for (const rule of rules) {
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
    errors.push('vendor-allowlist.json: each rule must be an object');
    continue;
  }
  const file = typeof rule.file === 'string' ? rule.file.replace(/\\/g, '/') : '';
  const patterns = Array.isArray(rule.patterns) ? rule.patterns.filter((p) => typeof p === 'string') : [];
  const reason = typeof rule.reason === 'string' ? rule.reason.trim() : '';
  if (!file) errors.push('vendor-allowlist.json: rule missing "file"');
  if (patterns.length === 0) errors.push(`vendor-allowlist.json: ${file || '<unknown>'} missing "patterns"`);
  if (!reason) errors.push(`vendor-allowlist.json: ${file || '<unknown>'} missing non-empty "reason"`);
  if (file && !existsSync(join(projectRoot, file))) {
    errors.push(`vendor-allowlist.json: stale file "${file}"`);
  }
  if (file) {
    const set = allowed.get(file) ?? new Set();
    for (const pattern of patterns) {
      if (!PATTERNS.some((entry) => entry.id === pattern)) {
        errors.push(`vendor-allowlist.json: ${file} has unknown pattern "${pattern}"`);
      }
      set.add(pattern);
    }
    allowed.set(file, set);
  }
}

const files = walk(srcRoot)
  .map((abs) => relative(projectRoot, abs).split(sep).join('/'))
  .filter((rel) => !TEST_PATH_RE.test(rel))
  .sort();

let violations = 0;
for (const rel of files) {
  const text = readFileSync(join(projectRoot, rel), 'utf8');
  for (const pattern of PATTERNS) {
    pattern.re.lastIndex = 0;
    let match;
    while ((match = pattern.re.exec(text)) !== null) {
      if (allowed.get(rel)?.has(pattern.id)) continue;
      violations += 1;
      errors.push(`${rel}:${lineAt(text, match.index)}: [${pattern.id}] ${pattern.message}`);
    }
  }
}

if (errors.length > 0) {
  for (const error of errors) console.error(error);
  console.error(`check-vendor: ${files.length} file(s) scanned, ${errors.length} error(s)`);
  process.exit(1);
}

console.log(`check-vendor: ${files.length} file(s) scanned, 0 violations`);
