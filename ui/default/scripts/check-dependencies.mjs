#!/usr/bin/env node
// Inverted dependency manifest (blueprint section 3).
//
// Every runtime dependency listed in package.json `dependencies` must be
// imported (static or dynamic) by production code under `src/`. A zero-import
// runtime dependency fails; there is no whitelist. Dev-only packages
// (`devDependencies`) are exempt. Comments and ordinary string content are
// ignored; type-only `import type`/`export type` statements are not counted as
// runtime usage. Test files and declaration files under `src/` are ignored.

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { posix } from 'node:path';

const projectRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const srcRoot = join(projectRoot, 'src');

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.vue']);
const TEST_PATH_RE = /(^|\/)__tests__(\/|$)|\.(test|spec)\.[cm]?[jt]sx?$/;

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

const pkg = JSON.parse(readFileSync(join(projectRoot, 'package.json'), 'utf8'));
const runtimeDeps = Object.keys(pkg.dependencies ?? {});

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
    used.add(packageName(specifier));
  }
}

const missing = runtimeDeps.filter((dep) => !used.has(dep));

if (missing.length > 0) {
  for (const dep of missing) {
    console.error(`check-dependencies: runtime dependency "${dep}" is never imported under src/`);
  }
  console.error(
    `check-dependencies: ${runtimeDeps.length} runtime dependency(ies), ${missing.length} zero-import`,
  );
  process.exit(1);
}

console.log(
  `check-dependencies: ${runtimeDeps.length} runtime dependency(ies), all imported under src/`,
);
