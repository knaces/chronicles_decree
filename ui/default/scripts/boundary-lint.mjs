#!/usr/bin/env node
// Boundary lint for ui/default (blueprint section 3).
//
// Enforces one-way layering and transport boundaries across src/**:
//   components/ui/**  -> openvue packages, vue, @/design, sibling wrappers only
//   components/**, views/** -> no sync layer imports; no transport globals
//   stores/**         -> sync facade only, contracts, other stores; no UI layers
//   sync/**           -> may use Dexie/transport/worker; no stores/views/components/design
//   contracts/**      -> only `zod` and relative modules inside contracts/
//   all non-sync code -> no dexie import; no fetch/EventSource/WebSocket/
//                        SharedWorker/XMLHttpRequest/Worker construction
//
// Test files (`__tests__/`, `*.test.*`, `*.spec.*`) are ignored.
// Reports `file:line: [rule] message` and exits 1 on any violation.

import { readdirSync, readFileSync } from 'node:fs';
import { join, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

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
      if (SOURCE_EXTENSIONS.has(ext)) out.push(full);
    }
  }
  return out;
}

/** Keep only <script> blocks of a Vue SFC, preserving line numbers. */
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

/** Replace comments with spaces (newlines preserved); strings stay intact. */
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

/** Replace string literal contents with spaces (newlines preserved). */
function maskStrings(code) {
  let out = '';
  let i = 0;
  let state = 'code';
  while (i < code.length) {
    const c = code[i];
    const n = code[i + 1];
    if (state === 'code') {
      if (c === "'") {
        state = 'single';
        out += ' ';
        i++;
        continue;
      }
      if (c === '"') {
        state = 'double';
        out += ' ';
        i++;
        continue;
      }
      if (c === '`') {
        state = 'template';
        out += ' ';
        i++;
        continue;
      }
      out += c;
      i++;
      continue;
    }
    const quote = state === 'single' ? "'" : state === 'double' ? '"' : '`';
    if (c === '\\') {
      out += ' ';
      if (n !== undefined) out += n === '\n' ? '\n' : ' ';
      i += 2;
      continue;
    }
    if (c === quote) {
      state = 'code';
      out += ' ';
      i++;
      continue;
    }
    out += c === '\n' ? '\n' : ' ';
    i++;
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

function extractImports(code) {
  const found = [];
  const patterns = [
    /\bimport\s+(?:type\s+)?[^;'"]*?\bfrom\s*['"]([^'"]+)['"]/g,
    /\bexport\s+(?:type\s+)?(?:\*(?:\s+as\s+[A-Za-z_$][\w$]*)?|\{[^}]*\})\s*from\s*['"]([^'"]+)['"]/g,
    /\bimport\s*['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(code)) !== null) {
      found.push({ specifier: match[1], index: match.index });
    }
  }
  return found;
}

function packageName(specifier) {
  if (specifier.startsWith('@')) {
    const parts = specifier.split('/');
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : specifier;
  }
  return specifier.split('/')[0];
}

function resolveSpecifier(specifier, fromRel) {
  if (specifier.startsWith('@/')) {
    return { kind: 'internal', rel: posix.normalize(specifier.slice(2)) };
  }
  if (specifier.startsWith('.')) {
    const dir = posix.dirname(fromRel);
    return { kind: 'internal', rel: posix.normalize(posix.join(dir, specifier)) };
  }
  return { kind: 'bare', pkg: packageName(specifier), specifier };
}

function isUnder(rel, folder) {
  return rel === folder || rel.startsWith(`${folder}/`);
}

const violations = [];
function violation(rel, line, rule, message) {
  violations.push({ rel, line, rule, message });
}

const files = walk(srcRoot);
let scanned = 0;

for (const absPath of files) {
  const rel = relative(srcRoot, absPath).split(sep).join('/');
  if (TEST_PATH_RE.test(rel)) continue;

  let text = readFileSync(absPath, 'utf8');
  if (absPath.toLowerCase().endsWith('.vue')) {
    text = scriptOnly(text);
  }
  const code = stripComments(text);
  const masked = maskStrings(code);
  scanned++;

  const isUiWrapper = rel.startsWith('components/ui/');
  const isComponentOrView = isUiWrapper || rel.startsWith('components/') || rel.startsWith('views/');
  const isStore = rel.startsWith('stores/');
  const isSync = rel.startsWith('sync/');
  const isContract = rel.startsWith('contracts/');

  for (const imp of extractImports(code)) {
    const line = lineAt(code, imp.index);
    const resolved = resolveSpecifier(imp.specifier, rel);

    if (isContract) {
      const allowed =
        (resolved.kind === 'bare' && resolved.pkg === 'zod') ||
        (resolved.kind === 'internal' && isUnder(resolved.rel, 'contracts'));
      if (!allowed) {
        violation(
          rel,
          line,
          'contracts-imports',
          `contracts may only import zod and relative contracts modules; found "${imp.specifier}"`,
        );
      }
    }

    if (isUiWrapper) {
      let allowed = false;
      if (resolved.kind === 'bare') {
        allowed = resolved.pkg === 'vue' || resolved.pkg === 'openvue' || resolved.pkg.startsWith('@openvue/');
      } else {
        allowed = isUnder(resolved.rel, 'design') || isUnder(resolved.rel, 'components/ui');
      }
      if (!allowed) {
        violation(
          rel,
          line,
          'ui-wrapper-imports',
          `components/ui may only import openvue packages, @/design, or vue; found "${imp.specifier}"`,
        );
      }
    } else if (isComponentOrView) {
      if (resolved.kind === 'internal' && isUnder(resolved.rel, 'sync')) {
        violation(rel, line, 'view-sync-import', `components/views may not import sync layer ("${imp.specifier}")`);
      }
    }

    if (isStore) {
      if (resolved.kind === 'bare' && resolved.pkg === 'dexie') {
        violation(rel, line, 'store-dexie', 'stores may not import dexie');
      }
      if (resolved.kind === 'internal') {
        if (isUnder(resolved.rel, 'sync')) {
          const facadeOnly =
            resolved.rel === 'sync' ||
            resolved.rel === 'sync/index' ||
            resolved.rel === 'sync/facade';
          if (!facadeOnly) {
            violation(
              rel,
              line,
              'store-sync-import',
              `stores may import only the sync facade ("@/sync" or "@/sync/facade"); found "${imp.specifier}"`,
            );
          }
        }
        if (
          isUnder(resolved.rel, 'views') ||
          isUnder(resolved.rel, 'components') ||
          isUnder(resolved.rel, 'design') ||
          isUnder(resolved.rel, 'app')
        ) {
          violation(
            rel,
            line,
            'store-ui-import',
            `stores may not import UI layers ("${imp.specifier}")`,
          );
        }
      }
    }

    if (isSync && resolved.kind === 'internal') {
      if (
        isUnder(resolved.rel, 'stores') ||
        isUnder(resolved.rel, 'views') ||
        isUnder(resolved.rel, 'components') ||
        isUnder(resolved.rel, 'design')
      ) {
        violation(
          rel,
          line,
          'sync-layer-import',
          `sync may not import stores/views/components/design ("${imp.specifier}")`,
        );
      }
    }

    if (!isSync) {
      if (resolved.kind === 'bare' && resolved.pkg === 'dexie') {
        violation(rel, line, 'dexie-outside-sync', 'only sync/ may import dexie');
      }
    }
  }

  if (!isSync) {
    const globalPatterns = [
      { re: /(?<![.\w$])fetch\s*\(/g, rule: 'transport-global', label: 'fetch(' },
      { re: /\bEventSource\b/g, rule: 'transport-global', label: 'EventSource' },
      { re: /\bWebSocket\b/g, rule: 'transport-global', label: 'WebSocket' },
      { re: /\bSharedWorker\b/g, rule: 'transport-global', label: 'SharedWorker' },
      { re: /\bXMLHttpRequest\b/g, rule: 'transport-global', label: 'XMLHttpRequest' },
      { re: /\bnew\s+Worker\s*\(/g, rule: 'transport-global', label: 'new Worker(' },
      { re: /\bnavigator\s*\.\s*serviceWorker\b/g, rule: 'transport-global', label: 'navigator.serviceWorker' },
    ];
    for (const { re, rule, label } of globalPatterns) {
      re.lastIndex = 0;
      let match;
      while ((match = re.exec(masked)) !== null) {
        violation(
          rel,
          lineAt(masked, match.index),
          rule,
          `transport/worker global "${label}" is only allowed under sync/`,
        );
      }
    }
  }
}

if (violations.length > 0) {
  violations.sort((a, b) => (a.rel === b.rel ? a.line - b.line : a.rel < b.rel ? -1 : 1));
  for (const v of violations) {
    console.error(`${v.rel}:${v.line}: [${v.rule}] ${v.message}`);
  }
  console.error(`boundary-lint: ${scanned} files scanned, ${violations.length} violation(s)`);
  process.exit(1);
}

console.log(`boundary-lint: ${scanned} files scanned, 0 violations`);
