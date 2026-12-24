#!/usr/bin/env node
// Boundary lint for ui/nuxtui (blueprint section 1).
//
// Enforces one-way layering and transport boundaries across src/**:
//   components/ui/**        -> vue, @nuxt/ui packages, @/design, sibling ui wrappers only
//   components/container/** -> no stores/views/app/surfaces/sync imports (presentational only)
//   components/**, views/** -> no sync layer imports; no transport globals; may import @/shared/*
//   composables/**          -> UI-only: no sync/ or views/ imports; stores, contracts, shared,
//                              design, components, surfaces, app, Vue/Nuxt UI/VueUse allowed
//   surfaces/**             -> no sync/ imports (Dexie/transport stay behind stores); stores,
//                              contracts, shared, design, components, views, app allowed
//   app/**                  -> no sync/ imports; composition root over stores, views,
//                              components, surfaces, router; exceptions need allowlist entries
//   stores/**               -> sync facade only, contracts, design registries, other stores,
//                            `@/shared/*` pure helpers, plus the color-mode bridge
//                            (app/color-mode.ts, theme storage owner); no views/components/surfaces imports
//   sync/**               -> may use Dexie/transport/worker and `@/shared/*`;
//                            no stores/views/components/design
//   compression/**        -> browser ONNX compression layer: relative
//                            compression modules and `@/shared/*` only;
//                            `@huggingface/transformers` dynamic import is
//                            allowed ONLY in compression/runtime.ts and
//                            `js-tiktoken` ONLY in compression/algorithm.ts;
//                            the single designated importer outside the
//                            layer is stores/compression.ts (C3 wiring)
//   shared/**             -> pure/transport-free: relative shared modules and @/contracts/* only;
//                            no stores/sync/views/components/app/surfaces/design, Dexie, transport globals
//   contracts/**          -> only `zod` and relative modules inside contracts/
//   design/**             -> vue, tailwindcss, @nuxt/ui, @iconify-json/lucide, @/design only
//   all non-sync/non-compression code -> no dexie import; no direct reka-ui
//                            import; no fetch/EventSource/WebSocket/
//                            SharedWorker/XMLHttpRequest/Worker construction
//                            (script code and Vue template expressions; bare/member/bracket/
//                            optional-chain fetch forms included)
//
// Test files (`__tests__/`, `*.test.*`, `*.spec.*`) are ignored.
// Violations can be suppressed only by explicit entries in
// `scripts/boundary-allowlist.json`:
//   { "rules": [{ "file": "src/...", "rule": "<rule id>",
//                 "specifier": "<import specifier or global label>", "reason": "..." }] }
// Missing/invalid schema, empty reasons, unknown rules, and stale entries that
// match zero violations fail.
// Reports `file:line: [rule] message` and exits 1 on any violation.

import { join, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import {
  SOURCE_EXTENSIONS,
  TEST_PATH_RE,
  extractTemplateExpressions,
  lineAt,
  maskStrings,
  parseVueSfc,
  stripJsComments,
  stripSourceComments,
  walkFiles,
} from './check-utils.mjs';

const defaultProjectRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));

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

const DESIGN_BARE_PACKAGES = new Set(['vue', 'tailwindcss', '@nuxt/ui', '@iconify-json/lucide']);
const STORE_BANNED_LAYERS = ['views', 'components', 'app', 'surfaces'];
// Stores apply the synced ui.prefs.theme through the single color-mode bridge
// owner (src/app/color-mode.ts, the only module touching the theme storage key).
const STORE_ALLOWED_APP_IMPORTS = new Set(['app/color-mode']);
const CONTAINER_BANNED_LAYERS = ['stores', 'views', 'app', 'surfaces', 'sync'];
const SYNC_BANNED_LAYERS = ['stores', 'views', 'components', 'design'];
const COMPOSABLES_BANNED_LAYERS = ['sync', 'views'];
const SURFACES_BANNED_LAYERS = ['sync'];
const APP_BANNED_LAYERS = ['sync'];
// `shared/` is pure and importable from stores/sync/views/components/container
// (their deny lists never include `shared`); shared itself may reach only
// relative shared modules and contracts.
const SHARED_BANNED_LAYERS = ['stores', 'sync', 'components', 'views', 'app', 'surfaces', 'design'];

const ALLOWLIST_REL = 'scripts/boundary-allowlist.json';
const BOUNDARY_RULE_IDS = new Set([
  'contracts-imports',
  'shared-imports',
  'shared-layer-import',
  'ui-wrapper-imports',
  'container-layer-import',
  'view-sync-import',
  'composables-layer-import',
  'surfaces-layer-import',
  'app-layer-import',
  'store-dexie',
  'store-sync-import',
  'store-ui-import',
  'sync-layer-import',
  'compression-layer-import',
  'transformers-import',
  'design-imports',
  'dexie-outside-sync',
  'reka-direct',
  'transport-global',
]);

const TRANSPORT_ACCESS_KEYS = [
  'fetch',
  'EventSource',
  'WebSocket',
  'SharedWorker',
  'XMLHttpRequest',
  'Worker',
  'serviceWorker',
];

const TRANSPORT_PATTERNS = [
  { re: /(?<![\w$])fetch\b/g, label: 'fetch' },
  { re: /\bEventSource\b/g, label: 'EventSource' },
  { re: /\bWebSocket\b/g, label: 'WebSocket' },
  { re: /\bSharedWorker\b/g, label: 'SharedWorker' },
  { re: /\bXMLHttpRequest\b/g, label: 'XMLHttpRequest' },
  { re: /\bnew\s+Worker\s*\(/g, label: 'new Worker(' },
  { re: /\bnavigator\s*(?:\?\.|\.)\s*serviceWorker\b/g, label: 'navigator.serviceWorker' },
];

function blankArray(text) {
  const chars = text.split('');
  const out = new Array(chars.length);
  for (let i = 0; i < chars.length; i++) out[i] = chars[i] === '\n' ? '\n' : ' ';
  return out;
}

function buildAnalysisCode(rel, text) {
  const ext = posix.extname(rel).toLowerCase();
  const fullStripped = stripSourceComments(text, ext);
  if (ext !== '.vue') {
    return { fullStripped, importCode: fullStripped, analysisCode: fullStripped };
  }
  const sfc = parseVueSfc(fullStripped);
  const analysis = blankArray(fullStripped);
  const importChars = blankArray(fullStripped);
  for (const script of sfc.scripts) {
    for (let j = 0; j < script.content.length; j++) {
      const c = script.content[j];
      analysis[script.start + j] = c;
      importChars[script.start + j] = c;
    }
  }
  if (sfc.template) {
    const expressions = extractTemplateExpressions(sfc.template.content, sfc.template.start);
    for (const expr of expressions) {
      const strippedExpr = stripJsComments(expr.value);
      for (let j = 0; j < strippedExpr.length; j++) {
        analysis[expr.start + j] = strippedExpr[j];
      }
    }
  }
  return {
    fullStripped,
    importCode: importChars.join(''),
    analysisCode: analysis.join(''),
  };
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function allowKey(rel, rule, specifier) {
  return `${rel}\u0000${rule}\u0000${specifier}`;
}

function allowViolation(message) {
  return { rel: ALLOWLIST_REL, line: 1, rule: 'boundary-allowlist', message };
}

function loadBoundaryAllowlist(projectRoot, allowFile) {
  let raw;
  try {
    raw = readFileSync(allowFile, 'utf8');
  } catch {
    return { entries: null, violations: [allowViolation(`missing ${ALLOWLIST_REL}`)] };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return {
      entries: null,
      violations: [allowViolation(`boundary-allowlist.json is not valid JSON: ${error.message}`)],
    };
  }
  const violations = [];
  if (!isPlainObject(parsed) || !Array.isArray(parsed.rules)) {
    return {
      entries: null,
      violations: [allowViolation('boundary-allowlist.json must contain a "rules" array')],
    };
  }
  for (const key of Object.keys(parsed)) {
    if (key !== 'rules') violations.push(allowViolation(`unknown top-level key "${key}"`));
  }
  const entries = new Map();
  for (const rule of parsed.rules) {
    if (!isPlainObject(rule)) {
      violations.push(allowViolation('each rule must be an object'));
      continue;
    }
    for (const key of Object.keys(rule)) {
      if (!['file', 'rule', 'specifier', 'reason'].includes(key)) {
        violations.push(allowViolation(`rule has unknown key "${key}"`));
      }
    }
    const file = typeof rule.file === 'string' ? rule.file.replace(/\\/g, '/') : '';
    const ruleId = typeof rule.rule === 'string' ? rule.rule.trim() : '';
    const specifier = typeof rule.specifier === 'string' ? rule.specifier : '';
    const reason = typeof rule.reason === 'string' ? rule.reason.trim() : '';
    const validFile =
      file !== '' &&
      file.trim() === file &&
      file.startsWith('src/') &&
      !file.split('/').includes('..');
    if (!validFile) {
      violations.push(
        allowViolation(`invalid rule file "${file}" (must be project-relative src/...)`),
      );
    }
    if (!ruleId) {
      violations.push(allowViolation(`${file || '<unknown>'} missing "rule"`));
    } else if (!BOUNDARY_RULE_IDS.has(ruleId)) {
      violations.push(allowViolation(`${file || '<unknown>'} has unknown rule "${ruleId}"`));
    }
    if (specifier.trim() === '') {
      violations.push(allowViolation(`${file || '<unknown>'} missing non-empty "specifier"`));
    }
    if (!reason) {
      violations.push(allowViolation(`${file || '<unknown>'} missing non-empty "reason"`));
    }
    if (validFile && !existsSync(join(projectRoot, file))) {
      violations.push(allowViolation(`stale file "${file}"`));
    }
    if (validFile && ruleId && specifier.trim() !== '' && reason) {
      const key = allowKey(file, ruleId, specifier);
      if (entries.has(key)) {
        violations.push(
          allowViolation(`duplicate allowlist entry for "${file}" [${ruleId}] "${specifier}"`),
        );
      } else {
        entries.set(key, { file, rule: ruleId, specifier });
      }
    }
  }
  if (violations.length > 0) return { entries: null, violations };
  return { entries, violations: [] };
}

/**
 * Run the boundary lint against a project root. Returns scanned count and
 * violations; callers decide how to print/exit.
 */
export function runBoundaryLint({ projectRoot = defaultProjectRoot, allowlistPath } = {}) {
  const allowFile = allowlistPath ?? join(projectRoot, ALLOWLIST_REL);
  const allowlist = loadBoundaryAllowlist(projectRoot, allowFile);
  if (!allowlist.entries) {
    return { scanned: 0, violations: allowlist.violations };
  }

  const srcRoot = join(projectRoot, 'src');
  const files = walkFiles(srcRoot, (name) => {
    const ext = posix.extname(name);
    return SOURCE_EXTENSIONS.has(ext);
  });

  const rawViolations = [];
  function violation(rel, line, rule, message, specifier = '') {
    rawViolations.push({ rel, line, rule, message, specifier });
  }

  let scanned = 0;

  for (const absPath of files) {
    const rel = relative(srcRoot, absPath).split(sep).join('/');
    if (TEST_PATH_RE.test(rel)) continue;

    const text = readFileSync(absPath, 'utf8');
    const { fullStripped, importCode, analysisCode } = buildAnalysisCode(rel, text);
    scanned++;

    const isUiWrapper = rel.startsWith('components/ui/');
    const isContainer = rel.startsWith('components/container/');
    const isComponentOrView = rel.startsWith('components/') || rel.startsWith('views/');
    const isStore = rel.startsWith('stores/');
    const isSync = rel.startsWith('sync/');
    const isContract = rel.startsWith('contracts/');
    const isDesign = rel.startsWith('design/');
    const isShared = rel.startsWith('shared/');
    const isComposables = rel.startsWith('composables/');
    const isSurfaces = rel.startsWith('surfaces/');
    const isApp = rel.startsWith('app/');
    const isCompression = rel.startsWith('compression/');
    const isCompressionRuntime = rel === 'compression/runtime.ts';

    for (const imp of extractImports(importCode)) {
      const line = lineAt(fullStripped, imp.index);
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
            imp.specifier,
          );
        }
      }

      if (isShared) {
        if (resolved.kind !== 'internal') {
          violation(
            rel,
            line,
            'shared-imports',
            `shared is pure/transport-free and may only import relative shared modules and @/contracts/*; found "${imp.specifier}"`,
            imp.specifier,
          );
        } else {
          const banned = SHARED_BANNED_LAYERS.find((layer) => isUnder(resolved.rel, layer));
          if (banned) {
            violation(
              rel,
              line,
              'shared-layer-import',
              `shared may not import @/${banned} ("${imp.specifier}")`,
              imp.specifier,
            );
          } else if (!isUnder(resolved.rel, 'shared') && !isUnder(resolved.rel, 'contracts')) {
            violation(
              rel,
              line,
              'shared-imports',
              `shared may only import relative shared modules and @/contracts/*; found "${imp.specifier}"`,
              imp.specifier,
            );
          }
        }
      }

      if (isUiWrapper) {
        let allowed = false;
        if (resolved.kind === 'bare') {
          allowed = resolved.pkg === 'vue' || resolved.pkg === '@nuxt/ui';
        } else {
          allowed = isUnder(resolved.rel, 'design') || isUnder(resolved.rel, 'components/ui');
        }
        if (!allowed) {
          violation(
            rel,
            line,
            'ui-wrapper-imports',
            `components/ui may only import vue, @nuxt/ui packages, @/design, or sibling ui wrappers; found "${imp.specifier}"`,
            imp.specifier,
          );
        }
      }

      if (isContainer && resolved.kind === 'internal') {
        const banned = CONTAINER_BANNED_LAYERS.find((layer) => isUnder(resolved.rel, layer));
        if (banned) {
          violation(
            rel,
            line,
            'container-layer-import',
            `components/container is presentational and may not import @/${banned} ("${imp.specifier}")`,
            imp.specifier,
          );
        }
      }

      if (isComponentOrView && resolved.kind === 'internal' && isUnder(resolved.rel, 'sync')) {
        violation(
          rel,
          line,
          'view-sync-import',
          `components/views may not import sync layer ("${imp.specifier}")`,
          imp.specifier,
        );
      }

      if (isComposables && resolved.kind === 'internal') {
        const banned = COMPOSABLES_BANNED_LAYERS.find((layer) => isUnder(resolved.rel, layer));
        if (banned) {
          violation(
            rel,
            line,
            'composables-layer-import',
            `composables are UI-only and may not import @/${banned} ("${imp.specifier}")`,
            imp.specifier,
          );
        }
      }

      if (isSurfaces && resolved.kind === 'internal') {
        const banned = SURFACES_BANNED_LAYERS.find((layer) => isUnder(resolved.rel, layer));
        if (banned) {
          violation(
            rel,
            line,
            'surfaces-layer-import',
            `surfaces may not import @/${banned} ("${imp.specifier}"); Dexie/transport/sync stay behind stores`,
            imp.specifier,
          );
        }
      }

      if (isApp && resolved.kind === 'internal') {
        const banned = APP_BANNED_LAYERS.find((layer) => isUnder(resolved.rel, layer));
        if (banned) {
          violation(
            rel,
            line,
            'app-layer-import',
            `app may not import @/${banned} ("${imp.specifier}"); composition root uses stores/surfaces/router, exceptions need ${ALLOWLIST_REL}`,
            imp.specifier,
          );
        }
      }

      if (isStore) {
        if (resolved.kind === 'bare' && resolved.pkg === 'dexie') {
          violation(rel, line, 'store-dexie', 'stores may not import dexie', imp.specifier);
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
                imp.specifier,
              );
            }
          }
          const banned = STORE_BANNED_LAYERS.find(
            (layer) =>
              isUnder(resolved.rel, layer) &&
              !(layer === 'app' && STORE_ALLOWED_APP_IMPORTS.has(resolved.rel)),
          );
          if (banned) {
            violation(
              rel,
              line,
              'store-ui-import',
              `stores may not import UI layers (@/${banned} "${imp.specifier}"); design registries and other stores are allowed`,
              imp.specifier,
            );
          }
        }
      }

      if (isSync && resolved.kind === 'internal') {
        const banned = SYNC_BANNED_LAYERS.find((layer) => isUnder(resolved.rel, layer));
        if (banned) {
          violation(
            rel,
            line,
            'sync-layer-import',
            `sync may not import stores/views/components/design ("${imp.specifier}")`,
            imp.specifier,
          );
        }
      }

      if (isCompression && resolved.kind === 'internal') {
        if (!isUnder(resolved.rel, 'compression') && !isUnder(resolved.rel, 'shared')) {
          violation(
            rel,
            line,
            'compression-layer-import',
            `compression may only import relative compression modules and @/shared/*; found "${imp.specifier}"`,
            imp.specifier,
          );
        }
      }

      if (
        !isCompression &&
        resolved.kind === 'internal' &&
        isUnder(resolved.rel, 'compression') &&
        rel !== 'stores/compression.ts'
      ) {
        violation(
          rel,
          line,
          'compression-layer-import',
          `only src/compression/** and src/stores/compression.ts may import the compression layer ("${imp.specifier}")`,
          imp.specifier,
        );
      }

      if (resolved.kind === 'bare' && resolved.pkg === '@huggingface/transformers') {
        if (!isCompressionRuntime) {
          violation(
            rel,
            line,
            'transformers-import',
            `@huggingface/transformers may only be imported by src/compression/runtime.ts; found "${imp.specifier}"`,
            imp.specifier,
          );
        }
      } else if (resolved.kind === 'bare' && resolved.pkg === 'js-tiktoken') {
        if (rel !== 'compression/algorithm.ts') {
          violation(
            rel,
            line,
            'compression-layer-import',
            `js-tiktoken may only be imported by src/compression/algorithm.ts; found "${imp.specifier}"`,
            imp.specifier,
          );
        }
      } else if (isCompression && resolved.kind === 'bare') {
        violation(
          rel,
          line,
          'compression-layer-import',
          `compression may not import bare packages (only compression/runtime.ts may import @huggingface/transformers); found "${imp.specifier}"`,
          imp.specifier,
        );
      }

      if (isDesign) {
        let allowed = false;
        if (resolved.kind === 'bare') {
          allowed = DESIGN_BARE_PACKAGES.has(resolved.pkg);
        } else {
          allowed = isUnder(resolved.rel, 'design');
        }
        if (!allowed) {
          violation(
            rel,
            line,
            'design-imports',
            `design may only import vue, tailwindcss, @nuxt/ui, @iconify-json/lucide, and @/design modules; found "${imp.specifier}"`,
            imp.specifier,
          );
        }
      }

      if (!isSync) {
        if (resolved.kind === 'bare' && resolved.pkg === 'dexie') {
          violation(rel, line, 'dexie-outside-sync', 'only sync/ may import dexie', imp.specifier);
        }
        if (resolved.kind === 'bare' && resolved.pkg === 'reka-ui') {
          violation(
            rel,
            line,
            'reka-direct',
            'Reka UI is transitive only; use Nuxt UI components instead of importing reka-ui directly',
            imp.specifier,
          );
        }
      }
    }

    if (!isSync && !isCompression) {
      const masked = maskStrings(analysisCode);
      const withKeys = maskStrings(analysisCode, { preserve: TRANSPORT_ACCESS_KEYS });
      const record = (index, label) => {
        violation(
          rel,
          lineAt(fullStripped, index),
          'transport-global',
          `transport/worker global "${label}" is only allowed under sync/ or compression/`,
          label,
        );
      };
      for (const { re, label } of TRANSPORT_PATTERNS) {
        re.lastIndex = 0;
        let match;
        while ((match = re.exec(masked)) !== null) {
          record(match.index, label);
        }
      }
      // Bracket/optional-chain access keys are string literals; run against the
      // string-preserving mask so `window['fetch']` / `globalThis?.['fetch']`
      // and bracket transport names are visible without matching message text.
      const bracketRe =
        /(?:[\w$)\]]|\?\.)\s*(?:\?\.)?\s*\[\s*(['"`])(fetch|EventSource|WebSocket|SharedWorker|XMLHttpRequest|Worker|serviceWorker)\1\s*\]/g;
      let match;
      while ((match = bracketRe.exec(withKeys)) !== null) {
        record(match.index, `['${match[2]}']`);
      }
    }
  }

  const violations = [];
  const matchedAllowEntries = new Set();
  for (const raw of rawViolations) {
    const key = allowKey(`src/${raw.rel}`, raw.rule, raw.specifier);
    if (allowlist.entries.has(key)) {
      matchedAllowEntries.add(key);
      continue;
    }
    violations.push(raw);
  }
  for (const [key, entry] of allowlist.entries) {
    if (!matchedAllowEntries.has(key)) {
      violations.push(
        allowViolation(
          `stale allowlist entry for "${entry.file}" [${entry.rule}] "${entry.specifier}" matched 0 violations; remove the entry`,
        ),
      );
    }
  }

  return { scanned, violations };
}

function main() {
  let result;
  try {
    result = runBoundaryLint();
  } catch (error) {
    console.error(`boundary-lint: ${error.message}`);
    process.exit(1);
  }
  if (result.violations.length > 0) {
    result.violations.sort((a, b) => (a.rel === b.rel ? a.line - b.line : a.rel < b.rel ? -1 : 1));
    for (const v of result.violations) {
      console.error(`${v.rel}:${v.line}: [${v.rule}] ${v.message}`);
    }
    console.error(`boundary-lint: ${result.scanned} files scanned, ${result.violations.length} violation(s)`);
    process.exit(1);
  }
  console.log(`boundary-lint: ${result.scanned} files scanned, 0 violations`);
}

const modulePath = fileURLToPath(import.meta.url);
const entryPath = process.argv[1] ? resolve(process.argv[1]) : '';
const isMain =
  entryPath &&
  (entryPath === modulePath ||
    (process.platform === 'win32' && entryPath.toLowerCase() === modulePath.toLowerCase()));
if (isMain) main();
