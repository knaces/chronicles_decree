#!/usr/bin/env node
// Design-layer guard for ui/nuxtui (docs/design-system.md "One theme owner").
//
// Bans outside src/design/**:
//   - raw Tailwind palette utilities (bg-slate-800, border-t-red-500, text-red-500, ...)
//   - arbitrary raw color values in utilities/properties (bg-[color:red], text-[rgb(...)])
//   - hex color literals (#fff, #1a2b3c, ...)
// Nested-scroll heuristic across src/** (test files and design layer skipped):
//   - vertical scroll utilities (overflow-y-auto, overflow-auto,
//     overflow-scroll, overflow-y-scroll) combined with a fixed-height utility
//     (h-*, max-h-*) or inline height/maxHeight style on the same element,
//     across class/class-binding literals, class arrays/objects, simple
//     script class constants, and view templates.
//
// Comments are stripped per block before scanning (newlines preserved). Reports
// `file:line: [rule] message` and exits 1 on any violation.

import { readFileSync } from 'node:fs';
import { join, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SOURCE_EXTENSIONS,
  TEST_PATH_RE,
  lineAt,
  maskStrings,
  parseVueSfc,
  scanTemplateTags,
  stringLiterals,
  stripSourceComments,
  walkFiles,
} from './check-utils.mjs';

const defaultProjectRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));

const PALETTE_COLORS = [
  'slate', 'gray', 'zinc', 'neutral', 'stone',
  'red', 'orange', 'amber', 'yellow', 'lime', 'green', 'emerald', 'teal',
  'cyan', 'sky', 'blue', 'indigo', 'violet', 'purple', 'fuchsia', 'pink', 'rose',
];
const PALETTE_SCALES = ['50', '100', '200', '300', '400', '500', '600', '700', '800', '900', '950'];
const COLOR_UTILITY_PREFIXES = [
  'border-x', 'border-y', 'border-t', 'border-r', 'border-b', 'border-l', 'border-s', 'border-e',
  'border', 'ring-offset', 'inset-ring', 'outline', 'divide', 'fill', 'stroke',
  'bg', 'text', 'ring', 'from', 'via', 'to', 'shadow', 'inset-shadow', 'drop-shadow',
  'text-shadow', 'accent', 'caret', 'decoration', 'placeholder',
];
// Any utility prefix + `-{paletteColor}-{scale}` (optionally /opacity), or the
// bare black/white palette entries. Variant prefixes (hover:, dark:, ...) are
// allowed because only the boundary character matters.
const PALETTE_UTILITY_RE = new RegExp(
  `(?<![\\w-])(?:${COLOR_UTILITY_PREFIXES.join('|')})-(?:` +
    `(?:${PALETTE_COLORS.join('|')})-(?:${PALETTE_SCALES.join('|')})` +
    `|black|white` +
    `)(?:\\/\\d+)?(?![\\w-])`,
  'g',
);
const ARBITRARY_UTILITY_RE = new RegExp(
  `(?<![\\w-])(?:${COLOR_UTILITY_PREFIXES.join('|')})-\\[([^\\]]+)\\](?![\\w-])`,
  'g',
);
const ARBITRARY_PROPERTY_RE =
  /(?<![\w-])\[(?:--)?(?:color|background(?:-color)?|border(?:-[a-z]+)?-color|outline-color|text-decoration-color|caret-color|accent-color|fill|stroke)\s*:\s*([^\]]+)\]/gi;
const PALETTE_WORD_RE = new RegExp(
  `(?<![A-Za-z0-9])(?:${PALETTE_COLORS.join('|')}|black|white)(?:-(?:${PALETTE_SCALES.join('|')}))?(?![A-Za-z0-9])`,
  'i',
);
const COLOR_FUNCTION_RE = /(?:rgba?|hsla?|hwb|oklab|oklch|lch|lab|color|color-mix|light-dark)\s*\(/i;
const HEX_IN_TEXT_RE = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})(?![0-9a-zA-Z_-])/;
const NON_COLOR_HINT_RE =
  /^\s*(?:length|number|percentage|image|url|position|size|angle|time|integer|line-width|family-name|generic-name|resolution|flex|numeric)\s*:/i;
// Hex colors 3/4/6/8 digits (not HTML numeric entities or Vue `#slot` names).
const HEX_RE = /(?<!&)#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})(?![0-9a-zA-Z_-])/g;

const SCROLL_RE = /(?<![\w-])(?:overflow-y-auto|overflow-y-scroll|overflow-auto|overflow-scroll)(?![\w-])/;
const FIXED_HEIGHT_RE =
  /(?<![\w-])(?:[a-z-]+:)*(?:max-)?h-(?!auto\b|fit\b|none\b)[\w[\]()./%:-]+/;
const INLINE_HEIGHT_RE =
  /(?:(?<![\w$])(maxHeight|height)|(['"`])((?:max-)?height)\2|(?<![\w-])((?:max-)?height))\s*:\s*/g;

function looksLikeArbitraryColor(content) {
  const trimmed = content.trim();
  if (!trimmed) return false;
  if (NON_COLOR_HINT_RE.test(trimmed)) return false;
  if (/^(?:url|image)\s*\(/i.test(trimmed)) return false;
  if (/^color\s*:/i.test(trimmed)) return true;
  // Hex values are separately reported by the hex-color rule.
  if (HEX_IN_TEXT_RE.test(trimmed)) return false;
  if (COLOR_FUNCTION_RE.test(trimmed)) return true;
  if (PALETTE_WORD_RE.test(trimmed)) return true;
  return false;
}

function tokenizeClass(text) {
  const scroll = SCROLL_RE.exec(text)?.[0] ?? null;
  const height = FIXED_HEIGHT_RE.exec(text)?.[0] ?? null;
  return { scroll, height };
}

function combineClassValues(values) {
  const result = { scroll: null, height: null };
  for (const value of values) {
    if (!result.scroll) result.scroll = SCROLL_RE.exec(value)?.[0] ?? null;
    if (!result.height) result.height = FIXED_HEIGHT_RE.exec(value)?.[0] ?? null;
    if (result.scroll && result.height) break;
  }
  return result;
}

function inlineHeightIn(text) {
  INLINE_HEIGHT_RE.lastIndex = 0;
  let match;
  while ((match = INLINE_HEIGHT_RE.exec(text)) !== null) {
    let i = match.index + match[0].length;
    while (i < text.length && /\s/.test(text[i])) i++;
    const quote = text[i];
    let value;
    if (quote === '"' || quote === "'" || quote === '`') {
      let j = i + 1;
      let buffer = '';
      while (j < text.length && text[j] !== quote) {
        if (text[j] === '\\') {
          buffer += text[j] + (text[j + 1] ?? '');
          j += 2;
          continue;
        }
        buffer += text[j];
        j++;
      }
      value = buffer;
    } else {
      let j = i;
      while (j < text.length && !/[;,}\n]/.test(text[j])) j++;
      value = text.slice(i, j);
    }
    const trimmed = value.trim();
    if (
      !trimmed ||
      /^(?:auto|fit-content|fit|none|normal|inherit|initial|unset|undefined|null)(?![\w-])/i.test(trimmed)
    ) {
      continue;
    }
    return match[1] || match[3] || match[4] || 'height';
  }
  return null;
}

function findExpressionEnd(code, start) {
  let i = start;
  while (i < code.length && /\s/.test(code[i])) i++;
  let depth = 0;
  while (i < code.length) {
    const c = code[i];
    const n = code[i + 1];
    if (c === "'" || c === '"' || c === '`') {
      const quote = c;
      i++;
      while (i < code.length && code[i] !== quote) {
        if (code[i] === '\\') i += 2;
        else i++;
      }
      if (i < code.length) i++;
      continue;
    }
    if (c === '(' || c === '[' || c === '{') {
      depth++;
      i++;
      continue;
    }
    if (c === ')' || c === ']' || c === '}') {
      depth--;
      i++;
      continue;
    }
    if (depth === 0 && (c === ';' || c === '\n')) break;
    i++;
  }
  return i;
}

function collectPendingConstants(code, baseOffset) {
  const pending = [];
  const maskedCode = maskStrings(code);
  const re = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]*?)?=/g;
  let match;
  while ((match = re.exec(maskedCode)) !== null) {
    const name = match[1];
    const exprStart = re.lastIndex;
    const end = findExpressionEnd(code, exprStart);
    const exprText = code.slice(exprStart, end);
    const literals = stringLiterals(exprText);
    const strings = new Set(literals.map((literal) => literal.value));
    const maskedExpr = maskStrings(exprText);
    const ids = new Set();
    const idRe = /(?<![\w$])([A-Za-z_$][\w$]*)/g;
    let idMatch;
    while ((idMatch = idRe.exec(maskedExpr)) !== null) ids.add(idMatch[1]);
    pending.push({
      name,
      strings,
      ids,
      offset: baseOffset + exprStart,
    });
    re.lastIndex = Math.max(re.lastIndex, end);
  }
  return pending;
}

function resolveConstants(pending) {
  const values = new Map();
  for (const item of pending) {
    const set = values.get(item.name) ?? new Set();
    for (const value of item.strings) set.add(value);
    values.set(item.name, set);
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const item of pending) {
      const set = values.get(item.name);
      for (const id of item.ids) {
        const referenced = values.get(id);
        if (!referenced) continue;
        for (const value of referenced) {
          if (!set.has(value)) {
            set.add(value);
            changed = true;
          }
        }
      }
    }
  }
  return values;
}

function bindingClassValues(expression, constants) {
  const literalValues = stringLiterals(expression).map((literal) => literal.value);
  const masked = maskStrings(expression);
  const extra = [];
  const idRe = /(?<![\w$])([A-Za-z_$][\w$]*)/g;
  let match;
  while ((match = idRe.exec(masked)) !== null) {
    const name = match[1];
    if (match.index > 0 && masked[match.index - 1] === '.') continue;
    let k = match.index + name.length;
    while (k < masked.length && /\s/.test(masked[k])) k++;
    if (masked[k] === '(') continue;
    const valueSet = constants.get(name);
    if (valueSet) extra.push(...valueSet);
  }
  return [...literalValues, ...extra];
}

/** Analyze one source file for design-rule violations (comment-stripped). */
export function analyzeDesignFile(rel, text) {
  if (TEST_PATH_RE.test(rel)) return [];
  if (rel === 'design' || rel.startsWith('design/')) return [];

  const ext = posix.extname(rel).toLowerCase();
  const stripped = stripSourceComments(text, ext);
  const errors = [];
  const nestedSeen = new Set();

  function addNested(index, scroll, height) {
    const line = lineAt(stripped, index);
    const key = `${line}:${scroll}:${height}`;
    if (nestedSeen.has(key)) return;
    nestedSeen.add(key);
    errors.push(
      `${rel}:${line}: [nested-scroll] "${scroll}" with fixed height "${height}" on one element; ` +
        `use the single container scroll owner`,
    );
  }

  // (a) raw Tailwind palette utilities
  PALETTE_UTILITY_RE.lastIndex = 0;
  let match;
  while ((match = PALETTE_UTILITY_RE.exec(stripped)) !== null) {
    errors.push(
      `${rel}:${lineAt(stripped, match.index)}: [raw-palette] raw palette utility "${match[0]}"; ` +
        `use semantic tokens or color/variant props`,
    );
  }

  // (b) arbitrary raw color utilities and properties
  ARBITRARY_UTILITY_RE.lastIndex = 0;
  while ((match = ARBITRARY_UTILITY_RE.exec(stripped)) !== null) {
    if (!looksLikeArbitraryColor(match[1])) continue;
    errors.push(
      `${rel}:${lineAt(stripped, match.index)}: [raw-palette] arbitrary raw color utility "${match[0]}"; ` +
        `use semantic tokens or color/variant props`,
    );
  }
  ARBITRARY_PROPERTY_RE.lastIndex = 0;
  while ((match = ARBITRARY_PROPERTY_RE.exec(stripped)) !== null) {
    if (!looksLikeArbitraryColor(match[1])) continue;
    errors.push(
      `${rel}:${lineAt(stripped, match.index)}: [raw-palette] arbitrary color property "${match[0]}"; ` +
        `use semantic tokens`,
    );
  }

  // (c) hex color literals
  HEX_RE.lastIndex = 0;
  while ((match = HEX_RE.exec(stripped)) !== null) {
    errors.push(
      `${rel}:${lineAt(stripped, match.index)}: [hex-color] hex color literal "${match[0]}"; ` +
        `use semantic tokens`,
    );
  }

  const isVue = ext === '.vue';
  const pendingConstants = [];
  if (isVue) {
    const sfc = parseVueSfc(stripped);
    for (const script of sfc.scripts) {
      pendingConstants.push(...collectPendingConstants(script.content, script.start));
      for (const literal of stringLiterals(script.content)) {
        const tokens = tokenizeClass(literal.value);
        if (tokens.scroll && tokens.height) {
          addNested(script.start + literal.start, tokens.scroll, tokens.height);
        }
      }
    }
  } else if (SOURCE_EXTENSIONS.has(ext)) {
    pendingConstants.push(...collectPendingConstants(stripped, 0));
    for (const literal of stringLiterals(stripped)) {
      const tokens = tokenizeClass(literal.value);
      if (tokens.scroll && tokens.height) {
        addNested(literal.start, tokens.scroll, tokens.height);
      }
    }
  }
  const constants = resolveConstants(pendingConstants);
  for (const item of pendingConstants) {
    const values = [...(constants.get(item.name) ?? item.strings)];
    const tokens = combineClassValues(values);
    if (tokens.scroll && tokens.height) {
      addNested(item.offset, tokens.scroll, tokens.height);
    }
  }

  if (isVue) {
    const sfc = parseVueSfc(stripped);
    if (sfc.template) {
      for (const tag of scanTemplateTags(sfc.template.content)) {
        let scrollClass = null;
        let heightLabel = null;
        const collect = (value) => {
          if (!scrollClass) scrollClass = SCROLL_RE.exec(value)?.[0] ?? null;
          if (!heightLabel) heightLabel = FIXED_HEIGHT_RE.exec(value)?.[0] ?? null;
        };
        for (const attr of tag.attrs) {
          if (!attr.hasValue) continue;
          const lname = attr.name.toLowerCase();
          if (lname === 'class') {
            collect(attr.value);
          } else if (lname === 'style') {
            const inline = inlineHeightIn(attr.value);
            if (inline && !heightLabel) heightLabel = inline;
          } else if (/^(?::|v-bind:)class(?:\.|$)/i.test(lname)) {
            for (const value of bindingClassValues(attr.value, constants)) collect(value);
          } else if (/^(?::|v-bind:)style(?:\.|$)/i.test(lname)) {
            const inline = inlineHeightIn(attr.value);
            if (inline && !heightLabel) heightLabel = inline;
          }
        }
        if (scrollClass && heightLabel) {
          addNested(sfc.template.start + tag.start, scrollClass, heightLabel);
        }
      }
    }
  }

  return errors;
}

/**
 * Run the design check against a project root. Returns scanned/errors; callers
 * decide how to print/exit.
 */
export function runDesignCheck({ projectRoot = defaultProjectRoot } = {}) {
  const srcRoot = join(projectRoot, 'src');
  const files = walkFiles(srcRoot, (name) => {
    const ext = posix.extname(name);
    return SOURCE_EXTENSIONS.has(ext) && !name.endsWith('.d.ts');
  });

  const entries = files
    .map((abs) => ({ abs, rel: relative(srcRoot, abs).split(sep).join('/') }))
    .sort((a, b) => a.rel.localeCompare(b.rel));

  const errors = [];
  let scanned = 0;
  for (const { abs, rel } of entries) {
    if (TEST_PATH_RE.test(rel)) continue;
    if (rel === 'design' || rel.startsWith('design/')) continue;
    scanned++;
    errors.push(...analyzeDesignFile(rel, readFileSync(abs, 'utf8')));
  }
  return { scanned, errors };
}

function main() {
  let result;
  try {
    result = runDesignCheck();
  } catch (error) {
    console.error(`check-design: ${error.message}`);
    process.exit(1);
  }
  if (result.errors.length > 0) {
    for (const error of result.errors) console.error(error);
    console.error(`check-design: ${result.scanned} file(s) scanned, ${result.errors.length} error(s)`);
    process.exit(1);
  }
  console.log(`check-design: ${result.scanned} file(s) scanned, 0 violations`);
}

const modulePath = fileURLToPath(import.meta.url);
const entryPath = process.argv[1] ? resolve(process.argv[1]) : '';
const isMain =
  entryPath &&
  (entryPath === modulePath ||
    (process.platform === 'win32' && entryPath.toLowerCase() === modulePath.toLowerCase()));
if (isMain) main();
