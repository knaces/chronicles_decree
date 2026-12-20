#!/usr/bin/env node
// Vendor-first primitive guard for ui/nuxtui (blueprint section 7).
//
// Flags hand-rolled primitives that the vendor-first rule replaces with
// Nuxt UI components:
//   - raw <details>/<summary> disclosures (use UAccordion/UCollapsible)
//   - raw <select> (use USelect/USelectMenu)
//   - raw <textarea> and <input> (including raw file inputs; use
//     UTextarea/UInput/UInputNumber/UCheckbox/UFileUpload)
//   - raw <dialog> (use UModal/USlideover via useOverlay)
//   - hand-rolled role="listbox" markup outside allowlisted intentional cases
//
// Matching is case-insensitive and comment-stripped per block. Besides raw
// template tags it detects dynamic `<component :is="'input'">`, render
// function/DOM calls (`h('input')`, `createElement('input')`, ...),
// `resolveComponent('input')`/`resolveDynamicComponent('input')`, and
// role listbox object/property/setAttribute forms.
//
// Intentional exceptions live in scripts/vendor-allowlist.json:
//   { "rules": [{ "file": "src/...", "patterns": ["<pattern label>"], "reason": "..." }] }
// Missing/invalid schema, missing reasons, unknown/duplicate patterns, stale
// files, and allowlisted patterns matching zero occurrences fail. Exits 1 on
// violations.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SOURCE_EXTENSIONS,
  TEST_PATH_RE,
  extractTemplateExpressions,
  lineAt,
  parseVueSfc,
  scanTemplateTags,
  stringLiterals,
  stripJsComments,
  stripSourceComments,
  walkFiles,
} from './check-utils.mjs';

const defaultProjectRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));

const RAW_TAG_RULES = [
  { id: 'raw-details', tag: 'details', message: 'raw <details> disclosure; use UAccordion/UCollapsible' },
  { id: 'raw-summary', tag: 'summary', message: 'raw <summary> disclosure; use UAccordion/UCollapsible' },
  { id: 'raw-select', tag: 'select', message: 'raw <select>; use USelect/USelectMenu' },
  { id: 'raw-textarea', tag: 'textarea', message: 'raw <textarea>; use UTextarea' },
  {
    id: 'raw-input',
    tag: 'input',
    message: 'raw <input> (including file inputs); use UInput/UInputNumber/UCheckbox/UFileUpload',
  },
  { id: 'raw-dialog', tag: 'dialog', message: 'raw <dialog>; use UModal/USlideover' },
];
const RAW_TAG_BY_NAME = new Map(RAW_TAG_RULES.map((rule) => [rule.tag, rule]));
const LISTBOX_RULE = {
  id: 'hand-rolled-listbox',
  message: 'hand-rolled role="listbox"; use Nuxt UI list components or allowlist intentionally',
};
const PATTERNS = [...RAW_TAG_RULES, LISTBOX_RULE];
const PATTERN_IDS = new Set(PATTERNS.map((entry) => entry.id));

const RENDER_FN_NAMES = 'h|createVNode|createElementVNode|createElementBlock|createBaseVNode|createBlock|createElement|jsx|jsxs';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isBannedTag(value) {
  return RAW_TAG_BY_NAME.has(String(value).trim().toLowerCase());
}

function ruleForTag(value) {
  return RAW_TAG_BY_NAME.get(String(value).trim().toLowerCase());
}

/** Analyze one source file for vendor-rule findings with original line numbers. */
export function analyzeVendorFile(rel, text) {
  const ext = posix.extname(rel).toLowerCase();
  const stripped = stripSourceComments(text, ext);
  const findings = [];
  const seen = new Set();

  function addFinding(id, index) {
    const rule = id === LISTBOX_RULE.id ? LISTBOX_RULE : PATTERNS.find((entry) => entry.id === id);
    if (!rule) return;
    const key = `${id}:${index}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({ id, index, line: lineAt(stripped, index), message: rule.message });
  }

  function scanScriptCode(rawCode, baseOffset) {
    const code = stripJsComments(rawCode);
    for (const rule of RAW_TAG_RULES) {
      const tag = rule.tag;
      const patterns = [
        new RegExp(
          `\\b(?:${RENDER_FN_NAMES})\\s*(?:\\?\\.)?\\s*\\(\\s*(['"\`])\\s*${tag}\\s*\\1`,
          'gi',
        ),
        new RegExp(
          `\\bcreateElementNS\\s*\\(\\s*[^,()]+,\\s*(['"\`])\\s*${tag}\\s*\\1`,
          'gi',
        ),
        new RegExp(
          `\\b(?:resolveComponent|resolveDynamicComponent)\\s*\\(\\s*(['"\`])\\s*${tag}\\s*\\1`,
          'gi',
        ),
      ];
      for (const re of patterns) {
        let match;
        while ((match = re.exec(code)) !== null) {
          addFinding(rule.id, baseOffset + match.index);
        }
      }
    }
    const roleRe = /(?<![\w$])role\s*[:=]\s*(['"`])\s*listbox\s*\1/gi;
    let match;
    while ((match = roleRe.exec(code)) !== null) {
      addFinding(LISTBOX_RULE.id, baseOffset + match.index);
    }
    const setAttrRe = /\bsetAttribute\s*\(\s*(['"`])\s*role\s*\1\s*,\s*(['"`])\s*listbox\s*\2/gi;
    while ((match = setAttrRe.exec(code)) !== null) {
      addFinding(LISTBOX_RULE.id, baseOffset + match.index);
    }
  }

  function scanTemplate(template, baseOffset) {
    for (const tag of scanTemplateTags(template)) {
      const rawRule = RAW_TAG_BY_NAME.get(tag.lowerName);
      if (rawRule) addFinding(rawRule.id, baseOffset + tag.start);

      for (const attr of tag.attrs) {
        const lname = attr.name.toLowerCase();
        if (!attr.hasValue) continue;
        if (tag.lowerName === 'component') {
          if (lname === 'is') {
            const rule = ruleForTag(attr.value);
            if (rule) addFinding(rule.id, baseOffset + tag.start);
          } else if (/^(?::|v-bind:)is(?:\.|$)/.test(lname)) {
            for (const literal of stringLiterals(attr.value)) {
              const rule = ruleForTag(literal.value);
              if (rule) addFinding(rule.id, baseOffset + tag.start);
            }
          }
        }
        if (lname === 'role') {
          if (attr.value.trim().toLowerCase() === 'listbox') {
            addFinding(LISTBOX_RULE.id, baseOffset + tag.start);
          }
        } else if (/^(?::|v-bind:)role(?:\.|$)/.test(lname)) {
          for (const literal of stringLiterals(attr.value)) {
            if (literal.value.trim().toLowerCase() === 'listbox') {
              addFinding(LISTBOX_RULE.id, baseOffset + tag.start);
            }
          }
        }
      }
    }
    for (const expr of extractTemplateExpressions(template, baseOffset)) {
      scanScriptCode(expr.value, expr.start);
    }
  }

  if (ext === '.vue') {
    const sfc = parseVueSfc(stripped);
    if (sfc.template) scanTemplate(sfc.template.content, sfc.template.start);
    for (const script of sfc.scripts) scanScriptCode(script.content, script.start);
  } else if (SOURCE_EXTENSIONS.has(ext)) {
    scanScriptCode(stripped, 0);
  }

  findings.sort((a, b) => (a.index === b.index ? a.id.localeCompare(b.id) : a.index - b.index));
  return findings;
}

/**
 * Run the vendor check against a project root. Returns errors/scanned counts;
 * callers decide how to print/exit.
 */
export function runVendorCheck({ projectRoot = defaultProjectRoot, allowlistPath } = {}) {
  const root = projectRoot;
  const allowFile = allowlistPath ?? join(root, 'scripts', 'vendor-allowlist.json');
  const errors = [];
  let allowlistRaw;
  try {
    allowlistRaw = readFileSync(allowFile, 'utf8');
  } catch {
    return { scanned: 0, violations: 0, errors: ['check-vendor: missing scripts/vendor-allowlist.json'] };
  }

  let allowlist;
  try {
    allowlist = JSON.parse(allowlistRaw);
  } catch (error) {
    return {
      scanned: 0,
      violations: 0,
      errors: [`check-vendor: vendor-allowlist.json is not valid JSON: ${error.message}`],
    };
  }

  if (!isPlainObject(allowlist)) {
    return {
      scanned: 0,
      violations: 0,
      errors: ['check-vendor: vendor-allowlist.json must contain a "rules" array'],
    };
  }
  const rules = allowlist.rules;
  if (!Array.isArray(rules)) {
    return {
      scanned: 0,
      violations: 0,
      errors: ['check-vendor: vendor-allowlist.json must contain a "rules" array'],
    };
  }
  for (const key of Object.keys(allowlist)) {
    if (key !== 'rules') errors.push(`vendor-allowlist.json: unknown top-level key "${key}"`);
  }

  const allowed = new Map();
  for (const rule of rules) {
    if (!isPlainObject(rule)) {
      errors.push('vendor-allowlist.json: each rule must be an object');
      continue;
    }
    for (const key of Object.keys(rule)) {
      if (!['file', 'patterns', 'reason'].includes(key)) {
        errors.push(`vendor-allowlist.json: rule has unknown key "${key}"`);
      }
    }
    const file = typeof rule.file === 'string' ? rule.file.replace(/\\/g, '/') : '';
    const patterns = Array.isArray(rule.patterns) ? rule.patterns : [];
    const reason = typeof rule.reason === 'string' ? rule.reason.trim() : '';
    if (!file || file.trim() !== file) {
      errors.push('vendor-allowlist.json: rule missing "file"');
    } else if (!file.startsWith('src/') || file.split('/').includes('..')) {
      errors.push(`vendor-allowlist.json: invalid rule file "${file}" (must be project-relative src/...)`);
    }
    if (!Array.isArray(rule.patterns) || patterns.length === 0) {
      errors.push(`vendor-allowlist.json: ${file || '<unknown>'} missing "patterns"`);
    }
    if (!reason) errors.push(`vendor-allowlist.json: ${file || '<unknown>'} missing non-empty "reason"`);
    const fileExists = Boolean(file) && existsSync(join(root, file));
    if (file && !fileExists) {
      errors.push(`vendor-allowlist.json: stale file "${file}"`);
    }
    if (file) {
      const set = allowed.get(file) ?? new Set();
      for (const pattern of patterns) {
        if (typeof pattern !== 'string') {
          errors.push(`vendor-allowlist.json: ${file} has non-string pattern entry`);
          continue;
        }
        if (!PATTERN_IDS.has(pattern)) {
          errors.push(`vendor-allowlist.json: ${file} has unknown pattern "${pattern}"`);
          continue;
        }
        if (set.has(pattern)) {
          errors.push(`vendor-allowlist.json: duplicate allowlist pattern "${pattern}" for "${file}"`);
        }
        if (fileExists) set.add(pattern);
      }
      if (set.size > 0 || allowed.has(file)) allowed.set(file, set);
    }
  }

  const srcRoot = join(root, 'src');
  if (!existsSync(srcRoot) || !statSync(srcRoot).isDirectory()) {
    errors.push('check-vendor: missing src/ directory');
    return { scanned: 0, violations: 0, errors };
  }

  const files = walkFiles(srcRoot, (name) => {
    const ext = posix.extname(name).toLowerCase();
    return SOURCE_EXTENSIONS.has(ext) && !name.endsWith('.d.ts');
  })
    .map((abs) => relative(root, abs).split(sep).join('/'))
    .filter((rel) => !TEST_PATH_RE.test(rel))
    .sort();

  const seenCounts = new Map();
  let violations = 0;
  for (const rel of files) {
    const text = readFileSync(join(root, rel), 'utf8');
    for (const finding of analyzeVendorFile(rel, text)) {
      const counts = seenCounts.get(rel) ?? new Map();
      counts.set(finding.id, (counts.get(finding.id) ?? 0) + 1);
      seenCounts.set(rel, counts);
      if (allowed.get(rel)?.has(finding.id)) continue;
      violations += 1;
      errors.push(`${rel}:${finding.line}: [${finding.id}] ${finding.message}`);
    }
  }

  for (const [file, patterns] of allowed) {
    for (const pattern of patterns) {
      const count = seenCounts.get(file)?.get(pattern) ?? 0;
      if (count === 0) {
        errors.push(
          `vendor-allowlist.json: stale pattern "${pattern}" for "${file}" matched 0 occurrences; remove the entry`,
        );
      }
    }
  }

  return { scanned: files.length, violations, errors };
}

function main() {
  let result;
  try {
    result = runVendorCheck();
  } catch (error) {
    console.error(`check-vendor: ${error.message}`);
    process.exit(1);
  }
  if (result.errors.length > 0) {
    for (const error of result.errors) console.error(error);
    console.error(`check-vendor: ${result.scanned} file(s) scanned, ${result.errors.length} error(s)`);
    process.exit(1);
  }
  console.log(`check-vendor: ${result.scanned} file(s) scanned, 0 violations`);
}

const modulePath = fileURLToPath(import.meta.url);
const entryPath = process.argv[1] ? resolve(process.argv[1]) : '';
const isMain =
  entryPath &&
  (entryPath === modulePath ||
    (process.platform === 'win32' && entryPath.toLowerCase() === modulePath.toLowerCase()));
if (isMain) main();
