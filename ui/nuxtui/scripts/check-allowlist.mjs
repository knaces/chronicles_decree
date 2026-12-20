#!/usr/bin/env node
// Wrapper allowlist check (blueprint section 6).
//
// Every file under `src/components/ui/` (except `allowlist.json`) must have an
// entry in `src/components/ui/allowlist.json`:
//   { "<path>": { "component": "<vendor component(s) wrapped>", "reason": "..." } }
// Keys may be relative to `src/components/ui/` (preferred) or project-root
// relative (`src/components/ui/...`); both normalize to the same key.
// Missing directory/file, invalid JSON/schema, invalid or duplicate keys,
// missing/extra entries, invalid entry fields, and empty component/reason
// strings fail. An explicit `{}` is valid only when no wrapper files exist (no
// implicit exceptions). Exits 1 on any failure.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { walkFiles } from './check-utils.mjs';

const defaultProjectRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PREFIX = 'src/components/ui/';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function normalizeKey(key) {
  let normalized = key.replace(/\\/g, '/').replace(/^\.\//, '');
  if (normalized.startsWith(PREFIX)) normalized = normalized.slice(PREFIX.length);
  return normalized;
}

function isValidKey(rawKey, normalized) {
  if (!rawKey || rawKey.trim() !== rawKey) return false;
  if (/^(?:\/|[A-Za-z]:)/.test(rawKey)) return false;
  if (!normalized || normalized === 'allowlist.json') return false;
  if (normalized.startsWith('/') || normalized.endsWith('/')) return false;
  const segments = normalized.split('/');
  return !segments.some((segment) => segment === '' || segment === '.' || segment === '..');
}

/**
 * Run the allowlist check against a project root. Returns files/errors; callers
 * decide how to print/exit.
 */
export function runAllowlistCheck({ projectRoot = defaultProjectRoot, uiDir, allowlistPath } = {}) {
  const root = projectRoot;
  const uiDirPath = uiDir ?? join(root, 'src', 'components', 'ui');
  const allowPath = allowlistPath ?? join(uiDirPath, 'allowlist.json');
  const errors = [];

  let uiStat = null;
  try {
    uiStat = existsSync(uiDirPath) ? statSync(uiDirPath) : null;
  } catch {
    uiStat = null;
  }
  if (!uiStat || !uiStat.isDirectory()) {
    return { files: [], errors: ['check-allowlist: missing src/components/ui directory'] };
  }

  let allowlistRaw;
  try {
    allowlistRaw = readFileSync(allowPath, 'utf8');
  } catch {
    return { files: [], errors: ['check-allowlist: missing src/components/ui/allowlist.json'] };
  }

  let allowlist;
  try {
    allowlist = JSON.parse(allowlistRaw);
  } catch (error) {
    return {
      files: [],
      errors: [`check-allowlist: allowlist.json is not valid JSON: ${error.message}`],
    };
  }

  if (!isPlainObject(allowlist)) {
    return {
      files: [],
      errors: ['check-allowlist: allowlist.json must be a JSON object mapping path -> {component, reason}'],
    };
  }

  let files;
  try {
    const resolvedAllow = resolve(allowPath);
    files = walkFiles(uiDirPath)
      .filter((abs) => resolve(abs) !== resolvedAllow)
      .map((abs) => relative(uiDirPath, abs).split(sep).join('/'))
      .sort();
  } catch (error) {
    return { files: [], errors: [`check-allowlist: cannot scan src/components/ui: ${error.message}`] };
  }

  const fileSet = new Set(files);
  const entries = new Map();

  for (const [rawKey, value] of Object.entries(allowlist)) {
    const key = normalizeKey(rawKey);
    if (!isValidKey(rawKey, key)) {
      errors.push(`allowlist.json: invalid entry key "${rawKey}"`);
      continue;
    }
    if (entries.has(key)) {
      errors.push(`allowlist.json: duplicate entry for "${key}"`);
      continue;
    }
    entries.set(key, value);
    if (!isPlainObject(value)) {
      errors.push(`allowlist.json: "${rawKey}" must map to {component, reason}`);
      continue;
    }
    for (const field of Object.keys(value)) {
      if (!['component', 'reason'].includes(field)) {
        errors.push(`allowlist.json: "${rawKey}" has unexpected field "${field}"`);
      }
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

  return { files, errors };
}

function main() {
  let result;
  try {
    result = runAllowlistCheck();
  } catch (error) {
    console.error(`check-allowlist: ${error.message}`);
    process.exit(1);
  }
  if (result.errors.length > 0) {
    for (const error of result.errors) console.error(error);
    console.error(`check-allowlist: ${result.files.length} wrapper file(s), ${result.errors.length} error(s)`);
    process.exit(1);
  }
  console.log(`check-allowlist: ${result.files.length} wrapper file(s), all allowlisted`);
}

const modulePath = fileURLToPath(import.meta.url);
const entryPath = process.argv[1] ? resolve(process.argv[1]) : '';
const isMain =
  entryPath &&
  (entryPath === modulePath ||
    (process.platform === 'win32' && entryPath.toLowerCase() === modulePath.toLowerCase()));
if (isMain) main();
