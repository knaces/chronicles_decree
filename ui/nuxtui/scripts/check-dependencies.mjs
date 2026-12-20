#!/usr/bin/env node
// Inverted dependency manifest and stack bans (blueprint section 1/6).
//
// Every runtime dependency listed in package.json `dependencies` must be
// imported (static or dynamic) by production code under `src/`. A zero-import
// runtime dependency fails. Dev-only packages (`devDependencies`) are exempt.
// Comments and ordinary string content are ignored; type-only `import type`/
// `export type` statements are not counted as runtime usage. Test files and
// declaration files under `src/` are ignored.
//
// Stack bans: `ai`, `@ai-sdk/vue`, `openvue`, and `@openvue/*` are rejected in
// package.json (dependencies and devDependencies) and in src/ imports.
//
// Scaffold staging: runtime packages pinned ahead of their owning sub-scope
// live in PENDING_IMPORTS. Entries are fail-loud: a stale entry (not declared,
// or already imported) fails, and every entry must be removed as soon as its
// owner imports the package.

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, posix, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const srcRoot = join(projectRoot, 'src');

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.vue']);
const TEST_PATH_RE = /(^|\/)__tests__(\/|$)|\.(test|spec)\.[cm]?[jt]sx?$/;

const BANNED_PACKAGES = new Set(['ai', '@ai-sdk/vue', 'openvue']);
const BANNED_PREFIXES = ['@openvue/'];

// Runtime pins recorded in package.json for later Phase 1 sub-scopes / phases.
// Each value names the owning layer that must import it and remove the entry.
const PENDING_IMPORTS = {};

function isBannedPackage(pkg) {
  return BANNED_PACKAGES.has(pkg) || BANNED_PREFIXES.some((prefix) => pkg.startsWith(prefix));
}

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
      const ext = posix.extname(entry.name);
      if (SOURCE_EXTENSIONS.has(ext) && !entry.name.endsWith('.d.ts')) out.push(full);
    }
  }
  return out;
}

function scriptOnly(text) {
  const chars = Array.from(text);
  const mask = new Array(chars.length).fill(' ');
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] === '\n') mask[i] = '\n';
  }
  const re = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = re.exec(text)) !== null) {
    const contentStart = match.index + match[0].indexOf('>') + 1;
    const content = match[1];
    for (let j = 0; j < content.length; j++) {
      mask[contentStart + j] = content[j];
    }
  }
  return mask.join('');
}

/** Strip comments while keeping string literals intact (for import parsing). */
function stripComments(code) {
  let out = '';
  let i = 0;
  let state = 'code';
  while (i < code.length) {
    const c = code[i];
    const n = code[i + 1];
    if (state === 'code') {
      if (c === '/' && n === '/') {
        state = 'line';
        out += '  ';
        i += 2;
        continue;
      }
      if (c === '/' && n === '*') {
        state = 'block';
        out += '  ';
        i += 2;
        continue;
      }
      if (c === "'") {
        state = 'single';
        out += c;
        i++;
        continue;
      }
      if (c === '"') {
        state = 'double';
        out += c;
        i++;
        continue;
      }
      if (c === '`') {
        state = 'template';
        out += c;
        i++;
        continue;
      }
      out += c;
      i++;
      continue;
    }
    if (state === 'line') {
      if (c === '\n') {
        state = 'code';
        out += c;
      } else {
        out += ' ';
      }
      i++;
      continue;
    }
    if (state === 'block') {
      if (c === '*' && n === '/') {
        state = 'code';
        out += '  ';
        i += 2;
      } else {
        out += c === '\n' ? '\n' : ' ';
        i++;
      }
      continue;
    }
    const quote = state === 'single' ? "'" : state === 'double' ? '"' : '`';
    if (c === '\\') {
      out += c;
      if (n !== undefined) out += n;
      i += 2;
      continue;
    }
    if (c === quote) {
      state = 'code';
      out += c;
      i++;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/** Collect runtime import specifiers (skipping type-only statements). */
function runtimeSpecifiers(code) {
  const specifiers = [];

  // import ... from 'x' / export ... from 'x' (skip `import type`/`export type`).
  const fromRe = /\b(import|export)\s+([^;'"]*?)\bfrom\s*['"]([^'"]+)['"]/g;
  let match;
  while ((match = fromRe.exec(code)) !== null) {
    const clause = match[2].trim();
    if (/^type\b/.test(clause)) continue;
    specifiers.push(match[3]);
  }

  // Side-effect import 'x'.
  const sideEffectRe = /\bimport\s*['"]([^'"]+)['"]/g;
  while ((match = sideEffectRe.exec(code)) !== null) {
    specifiers.push(match[1]);
  }

  // Dynamic import('x') and require('x').
  const dynamicRe = /\b(?:import|require)\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  while ((match = dynamicRe.exec(code)) !== null) {
    specifiers.push(match[1]);
  }

  return specifiers;
}

function packageName(specifier) {
  if (specifier.startsWith('@')) {
    const parts = specifier.split('/');
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : specifier;
  }
  return specifier.split('/')[0];
}

const failures = [];

const pkg = JSON.parse(readFileSync(join(projectRoot, 'package.json'), 'utf8'));
const runtimeDeps = Object.keys(pkg.dependencies ?? {});

for (const section of ['dependencies', 'devDependencies']) {
  for (const name of Object.keys(pkg[section] ?? {})) {
    if (isBannedPackage(name)) {
      failures.push(`check-dependencies: banned package "${name}" is not allowed in package.json ${section}`);
    }
  }
}

const used = new Set();
const files = walk(srcRoot);

for (const absPath of files) {
  const rel = relative(srcRoot, absPath).split(sep).join('/');
  if (TEST_PATH_RE.test(rel)) continue;

  let text = readFileSync(absPath, 'utf8');
  if (absPath.toLowerCase().endsWith('.vue')) text = scriptOnly(text);
  const code = stripComments(text);

  for (const specifier of runtimeSpecifiers(code)) {
    if (
      specifier.startsWith('.') ||
      specifier.startsWith('/') ||
      specifier.startsWith('@/') ||
      specifier.startsWith('node:')
    ) {
      continue;
    }
    const name = packageName(specifier);
    if (isBannedPackage(name)) {
      failures.push(`check-dependencies: src/${rel} imports banned package "${name}" ("${specifier}")`);
    }
    used.add(name);
  }
}

const pendingNames = Object.keys(PENDING_IMPORTS);
for (const dep of pendingNames) {
  if (!runtimeDeps.includes(dep)) {
    failures.push(
      `check-dependencies: PENDING_IMPORTS entry "${dep}" (${PENDING_IMPORTS[dep]}) is not a package.json dependency; remove the entry`,
    );
  }
  if (used.has(dep)) {
    failures.push(
      `check-dependencies: PENDING_IMPORTS entry "${dep}" (${PENDING_IMPORTS[dep]}) is now imported under src/; remove the entry`,
    );
  }
}

const pendingSet = new Set(pendingNames);
const missing = runtimeDeps.filter((dep) => !used.has(dep) && !pendingSet.has(dep));
for (const dep of missing) {
  failures.push(`check-dependencies: runtime dependency "${dep}" is never imported under src/`);
}

if (failures.length > 0) {
  for (const failure of failures) console.error(failure);
  console.error(`check-dependencies: ${failures.length} error(s)`);
  process.exit(1);
}

console.log(
  `check-dependencies: ${runtimeDeps.length} runtime dependency(ies), all imported or staged (${pendingNames.length} staged)`,
);
