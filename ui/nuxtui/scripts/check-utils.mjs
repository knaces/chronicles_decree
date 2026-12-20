// Shared helpers for ui/nuxtui project static checks.
//
// Keeps comment stripping, Vue template scanning, and source walking in one
// owner so boundary/allowlist/vendor/design checks agree on paths and offsets.
// All comment strippers preserve string contents and file length (newlines
// retained), so match indexes map back to original line numbers.

import { readdirSync } from 'node:fs';
import { join, posix } from 'node:path';

export const SOURCE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.mjs',
  '.cjs',
  '.vue',
]);

export const TEST_PATH_RE = /(^|\/)__tests__(\/|$)|\.(test|spec)\.[cm]?[jt]sx?$/;

export function isTestPath(rel) {
  return TEST_PATH_RE.test(rel);
}

export function walkFiles(dir, accept = () => true) {
  const out = [];
  const entries = readdirSync(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, accept));
    } else if (entry.isFile() && accept(entry.name, full)) {
      out.push(full);
    }
  }
  return out;
}

export function lineAt(text, index) {
  let line = 1;
  const limit = Math.min(index, text.length);
  for (let i = 0; i < limit; i++) {
    if (text[i] === '\n') line++;
  }
  return line;
}

/** Replace comments with spaces while keeping newlines and strings intact. */
export function stripJsComments(code) {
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

/** Replace HTML comments with spaces (newlines preserved). */
export function stripHtmlComments(text) {
  return text.replace(/<!--[\s\S]*?-->/g, (match) => match.replace(/[^\n]/g, ' '));
}

/** Replace CSS block comments with spaces (newlines/strings preserved). */
export function stripCssComments(css) {
  let out = '';
  let i = 0;
  let state = 'code';
  while (i < css.length) {
    const c = css[i];
    const n = css[i + 1];
    if (state === 'code') {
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
      out += c;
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
    const quote = state === 'single' ? "'" : '"';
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

function findTagEnd(text, from) {
  let quote = null;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      continue;
    }
    if (c === '>') return i;
  }
  return -1;
}

function readAttributes(text, start, end) {
  const attrs = [];
  let i = start;
  while (i < end) {
    while (i < end && /\s/.test(text[i])) i++;
    if (i >= end) break;
    if (text[i] === '/' && i + 1 === end) break;
    if (text[i] === '>') break;
    const nameStart = i;
    while (i < end && !/[\s=/>]/.test(text[i])) i++;
    const name = text.slice(nameStart, i);
    if (!name) {
      i++;
      continue;
    }
    while (i < end && /\s/.test(text[i])) i++;
    let hasValue = false;
    let value = '';
    let valueStart = i;
    let valueEnd = i;
    if (text[i] === '=') {
      hasValue = true;
      i++;
      while (i < end && /\s/.test(text[i])) i++;
      const q = text[i];
      if (q === '"' || q === "'") {
        i++;
        valueStart = i;
        while (i < end && text[i] !== q) i++;
        valueEnd = i;
        value = text.slice(valueStart, valueEnd);
        if (i < end && text[i] === q) i++;
      } else {
        valueStart = i;
        while (i < end && !/[\s>]/.test(text[i])) i++;
        valueEnd = i;
        value = text.slice(valueStart, valueEnd);
      }
    }
    attrs.push({ name, value, hasValue, nameStart, valueStart, valueEnd });
  }
  return attrs;
}

/** Locate top-level template/script/style blocks of a Vue SFC. */
export function parseVueSfc(text) {
  const result = { template: null, scripts: [], styles: [] };
  let i = 0;
  while (i < text.length) {
    const lt = text.indexOf('<', i);
    if (lt === -1) break;
    if (text.startsWith('<!--', lt)) {
      const end = text.indexOf('-->', lt + 4);
      i = end === -1 ? text.length : end + 3;
      continue;
    }
    const match = /^<(template|script|style)\b/i.exec(text.slice(lt));
    if (!match) {
      i = lt + 1;
      continue;
    }
    const tagName = match[1].toLowerCase();
    const tagEnd = findTagEnd(text, lt + match[0].length);
    if (tagEnd === -1) break;
    const attrs = readAttributes(text, lt + match[0].length, tagEnd);
    const contentStart = tagEnd + 1;

    if (tagName === 'template') {
      let depth = 1;
      let j = contentStart;
      let closeStart = -1;
      let closeEnd = -1;
      while (j < text.length) {
        const nextLt = text.indexOf('<', j);
        if (nextLt === -1) break;
        if (text.startsWith('<!--', nextLt)) {
          const end = text.indexOf('-->', nextLt + 4);
          j = end === -1 ? text.length : end + 3;
          continue;
        }
        const closeMatch = /^<\/template\s*>/i.exec(text.slice(nextLt));
        if (closeMatch) {
          depth--;
          if (depth === 0) {
            closeStart = nextLt;
            closeEnd = nextLt + closeMatch[0].length;
            break;
          }
          j = nextLt + closeMatch[0].length;
          continue;
        }
        const openMatch = /^<template(?=[\s/>])/i.exec(text.slice(nextLt));
        if (openMatch) {
          const nestedEnd = findTagEnd(text, nextLt + openMatch[0].length);
          if (nestedEnd === -1) break;
          if (text[nestedEnd - 1] !== '/') depth++;
          j = nestedEnd + 1;
          continue;
        }
        j = nextLt + 1;
      }
      if (closeStart !== -1 && !result.template) {
        result.template = {
          content: text.slice(contentStart, closeStart),
          start: contentStart,
          end: closeStart,
          attrs,
        };
      }
      i = closeEnd === -1 ? text.length : closeEnd;
      continue;
    }

    const closeRe = new RegExp(`</${tagName}\\s*>`, 'i');
    const closeMatch = closeRe.exec(text.slice(contentStart));
    if (!closeMatch) break;
    const closeStart = contentStart + closeMatch.index;
    const block = {
      content: text.slice(contentStart, closeStart),
      start: contentStart,
      end: closeStart,
      attrs,
    };
    if (tagName === 'script') result.scripts.push(block);
    else result.styles.push(block);
    i = closeStart + closeMatch[0].length;
  }
  return result;
}

function applyReplacements(text, replacements) {
  const sorted = replacements.slice().sort((a, b) => a.start - b.start);
  let out = '';
  let cursor = 0;
  for (const replacement of sorted) {
    out += text.slice(cursor, replacement.start) + replacement.text;
    cursor = replacement.start + replacement.text.length;
  }
  return out + text.slice(cursor);
}

/**
 * Strip comments for a source file by block: Vue template HTML comments,
 * script JS comments, style CSS comments; JS/TS and CSS files respectively.
 * Full length is preserved so offsets map to original lines.
 */
export function stripSourceComments(text, ext) {
  const lower = (ext || '').toLowerCase();
  if (lower === '.vue') {
    const sfc = parseVueSfc(text);
    const replacements = [];
    if (sfc.template) {
      const stripped = stripHtmlComments(sfc.template.content);
      replacements.push({ start: sfc.template.start, text: stripped });
    }
    for (const script of sfc.scripts) {
      replacements.push({ start: script.start, text: stripJsComments(script.content) });
    }
    for (const style of sfc.styles) {
      replacements.push({ start: style.start, text: stripCssComments(style.content) });
    }
    return applyReplacements(text, replacements);
  }
  if (lower === '.css') return stripCssComments(text);
  return stripJsComments(text);
}

/** Scan open tags in a Vue template, ignoring comments/doctype/closing tags. */
export function scanTemplateTags(template) {
  const source = template;
  const tags = [];
  let i = 0;
  while (i < source.length) {
    const lt = source.indexOf('<', i);
    const moustache = source.indexOf('{{', i);
    if (moustache !== -1 && (lt === -1 || moustache < lt)) {
      const close = source.indexOf('}}', moustache + 2);
      i = close === -1 ? source.length : close + 2;
      continue;
    }
    if (lt === -1) break;
    if (source.startsWith('<!--', lt)) {
      const end = source.indexOf('-->', lt + 4);
      i = end === -1 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith('</', lt)) {
      const end = findTagEnd(source, lt + 2);
      i = end === -1 ? source.length : end + 1;
      continue;
    }
    if (source[lt + 1] === '!' || source[lt + 1] === '?') {
      const end = findTagEnd(source, lt + 2);
      i = end === -1 ? source.length : end + 1;
      continue;
    }
    const match = /^<([A-Za-z][A-Za-z0-9:._-]*)/.exec(source.slice(lt));
    if (!match) {
      i = lt + 1;
      continue;
    }
    const tagEnd = findTagEnd(source, lt + match[0].length);
    if (tagEnd === -1) break;
    const name = match[1];
    const attrs = readAttributes(source, lt + match[0].length, tagEnd);
    tags.push({
      name,
      lowerName: name.toLowerCase(),
      start: lt,
      end: tagEnd + 1,
      attrs,
      selfClosing: source[tagEnd - 1] === '/',
    });
    i = tagEnd + 1;
  }
  return tags;
}

/** True for Vue directive attributes whose value is a JS expression. */
export function isExpressionAttr(name) {
  if (!name) return false;
  const first = name[0];
  if (first === ':' || first === '@' || first === '#' || first === '.') return true;
  return /^v-/i.test(name);
}

/**
 * Extract JS expression regions from a Vue template: moustache interpolations
 * outside tags and dynamic directive attribute values.
 */
export function extractTemplateExpressions(template, baseOffset = 0) {
  const cleaned = stripHtmlComments(template);
  const tags = scanTemplateTags(cleaned);
  const moustaches = [];
  const moustacheRe = /\{\{([\s\S]*?)\}\}/g;
  let cursor = 0;
  const segments = [];
  for (const tag of tags) {
    if (tag.start > cursor) segments.push([cursor, tag.start]);
    cursor = Math.max(cursor, tag.end);
  }
  if (cursor < cleaned.length) segments.push([cursor, cleaned.length]);
  for (const [start, end] of segments) {
    const segment = cleaned.slice(start, end);
    let match;
    while ((match = moustacheRe.exec(segment)) !== null) {
      const innerStart = match.index + 2;
      moustaches.push({
        value: match[1],
        start: start + innerStart,
        localStart: start + match.index,
      });
    }
  }
  const expressions = [];
  for (const tag of tags) {
    for (const attr of tag.attrs) {
      if (!attr.hasValue) continue;
      if (!isExpressionAttr(attr.name)) continue;
      expressions.push({
        value: cleaned.slice(attr.valueStart, attr.valueEnd),
        start: baseOffset + attr.valueStart,
      });
    }
  }
  for (const moustache of moustaches) {
    expressions.push({
      value: moustache.value,
      start: baseOffset + moustache.start,
    });
  }
  expressions.sort((a, b) => a.start - b.start);
  return expressions;
}

/**
 * Extract quoted string literals (single, double, template) with offsets.
 * `start` is the content start; `quoteStart`/`end` include the quotes.
 */
export function stringLiterals(text) {
  const found = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c !== "'" && c !== '"' && c !== '`') {
      i++;
      continue;
    }
    const quoteStart = i;
    const start = i + 1;
    i++;
    while (i < text.length && text[i] !== c) {
      if (text[i] === '\\') i++;
      i++;
    }
    found.push({ value: text.slice(start, i), start, quoteStart, end: i + 1 });
    i++;
  }
  return found;
}

/**
 * Replace string literal contents with spaces (newlines preserved). Supports
 * template-literal `${...}` expressions (their code stays visible) and can
 * preserve exact string values listed in `preserve` for bracket-key checks.
 */
export function maskStrings(code, options = {}) {
  const preserveSet = options.preserve ? new Set(options.preserve) : null;
  let i = 0;
  let out = '';

  function emitMasked(c) {
    out += c === '\n' ? '\n' : ' ';
  }

  function maskSimpleOrString(quote) {
    const start = i;
    let k = i + 1;
    let end = -1;
    while (k < code.length) {
      const c = code[k];
      if (c === '\\') {
        k += 2;
        continue;
      }
      if (c === quote) {
        end = k;
        break;
      }
      k++;
    }
    if (end === -1) {
      for (let p = start; p < code.length; p++) emitMasked(code[p]);
      i = code.length;
      return;
    }
    const content = code.slice(start + 1, end);
    if (preserveSet && preserveSet.has(content)) {
      out += code.slice(start, end + 1);
      i = end + 1;
      return;
    }
    for (let p = start; p <= end; p++) emitMasked(code[p]);
    i = end + 1;
  }

  function readString(quote) {
    if (quote !== '`') {
      maskSimpleOrString(quote);
      return;
    }
    // Check whether the template literal is simple (no ${ interpolation).
    const start = i;
    let k = i + 1;
    let simple = true;
    let end = -1;
    while (k < code.length) {
      const c = code[k];
      if (c === '\\') {
        k += 2;
        continue;
      }
      if (c === '$' && code[k + 1] === '{') {
        simple = false;
        break;
      }
      if (c === '`') {
        end = k;
        break;
      }
      k++;
    }
    if (simple && end !== -1) {
      const content = code.slice(start + 1, end);
      if (preserveSet && preserveSet.has(content)) {
        out += code.slice(start, end + 1);
        i = end + 1;
        return;
      }
      for (let p = start; p <= end; p++) emitMasked(code[p]);
      i = end + 1;
      return;
    }
    // Template literal with interpolation: mask literal text, keep expression code.
    emitMasked('`');
    i++;
    while (i < code.length) {
      const c = code[i];
      const n = code[i + 1];
      if (c === '\\') {
        emitMasked(c);
        if (n !== undefined) {
          emitMasked(n);
          i += 2;
        } else {
          i++;
        }
        continue;
      }
      if (c === '`') {
        emitMasked(c);
        i++;
        return;
      }
      if (c === '$' && n === '{') {
        out += '  ';
        i += 2;
        let depth = 1;
        while (i < code.length && depth > 0) {
          const ch = code[i];
          const nx = code[i + 1];
          if (ch === "'" || ch === '"' || ch === '`') {
            readString(ch);
            continue;
          }
          if (ch === '{') {
            depth++;
            out += ch;
            i++;
            continue;
          }
          if (ch === '}') {
            depth--;
            out += ' ';
            i++;
            continue;
          }
          out += ch;
          i++;
        }
        continue;
      }
      emitMasked(c);
      i++;
    }
  }

  while (i < code.length) {
    const c = code[i];
    if (c === "'" || c === '"' || c === '`') {
      readString(c);
      continue;
    }
    out += c;
    i++;
  }
  return out;
}
