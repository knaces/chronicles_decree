#!/usr/bin/env node
// Wrapper allowlist check (blueprint section 3).
//
// Every file under `src/components/ui/` (except `allowlist.json`) must have an
// entry in `src/components/ui/allowlist.json`:
//   { "<path>": { "component": "<vendor component(s) wrapped>", "reason": "..." } }
// Keys may be relative to `src/components/ui/` (preferred) or project-root
// relative (`src/components/ui/...`); both normalize to the same key.
// Missing entries, extra entries, duplicate keys, invalid entries, and empty
// component/reason strings all fail. Exits 1 on any failure.

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const uiDir = join(projectRoot, 'src', 'components', 'ui');
const allowlistPath = join(uiDir, 'allowlist.json');
const PREFIX = 'src/components/ui/';

function walk(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, out);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function normalizeKey(key) {
  let normalized = key.replace(/\\/g, '/').replace(/^\.\//, '');
  if (normalized.startsWith(PREFIX)) normalized = normalized.slice(PREFIX.length);
  return normalized;
}

const errors = [];

let allowlistRaw;
try {
  allowlistRaw = readFileSync(allowlistPath, 'utf8');
} catch {
  console.error(`check-allowlist: missing ${PREFIX}allowlist.json`);
  process.exit(1);
}

let allowlist;
try {
  allowlist = JSON.parse(allowlistRaw);
} catch (error) {
  console.error(`check-allowlist: allowlist.json is not valid JSON: ${error.message}`);
  process.exit(1);
}

if (allowlist === null || typeof allowlist !== 'object' || Array.isArray(allowlist)) {
  console.error('check-allowlist: allowlist.json must be a JSON object mapping path -> {component, reason}');
  process.exit(1);
}

const files = walk(uiDir)
  .filter((abs) => abs !== allowlistPath)
  .map((abs) => relative(uiDir, abs).split(sep).join('/'))
  .sort();

const fileSet = new Set(files);
const entries = new Map();

for (const [rawKey, value] of Object.entries(allowlist)) {
  const key = normalizeKey(rawKey);
  if (entries.has(key)) {
    errors.push(`allowlist.json: duplicate entry for "${key}"`);
    continue;
  }
  entries.set(key, value);
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    errors.push(`allowlist.json: "${rawKey}" must map to {component, reason}`);
    continue;
  }
  if (typeof value.component !== 'string' || value.component.trim() === '') {
    errors.push(`allowlist.json: "${rawKey}" is missing a non-empty "component"`);
  }
  if (typeof value.reason !== 'string' || value.reason.trim() === '') {
    errors.push(`allowlist.json: "${rawKey}" is missing a non-empty "reason"`);
  }
  if (!fileSet.has(key)) {
    errors.push(`allowlist.json: extra entry "${rawKey}" has no matching file under ${PREFIX}`);
  }
}

for (const file of files) {
  if (!entries.has(file)) {
    errors.push(`${PREFIX}${file}: missing allowlist entry in ${PREFIX}allowlist.json`);
  }
}

if (errors.length > 0) {
  for (const error of errors) console.error(error);
  console.error(`check-allowlist: ${files.length} wrapper file(s), ${errors.length} error(s)`);
  process.exit(1);
}

console.log(`check-allowlist: ${files.length} wrapper file(s), all allowlisted`);
