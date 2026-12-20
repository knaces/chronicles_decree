// Import-boundary regression for the shared config-form stack: feature-neutral
// config-form components/helpers stay independent of profile/connection domains,
// and settings/admin never import components/connections directly.
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, posix, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const CONFIG_FORM_DIR = join(SRC_ROOT, 'components', 'config-form');
const SETTINGS_DIR = join(SRC_ROOT, 'components', 'settings');
const TEST_PATH_RE = /(^|\/)__tests__(\/|$)|\.(test|spec)\.[cm]?[jt]sx?$/;
const SOURCE_EXT_RE = /\.(?:ts|vue)$/;

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (SOURCE_EXT_RE.test(entry.name)) out.push(full);
  }
  return out;
}

function importSpecifiers(text: string): string[] {
  const out: string[] = [];
  const patterns = [
    /\bimport\s+(?:type\s+)?[^;'"]*?\bfrom\s*['"]([^'"]+)['"]/g,
    /\bexport\s+(?:type\s+)?(?:\*(?:\s+as\s+[A-Za-z_$][\w$]*)?|\{[^}]*\})\s*from\s*['"]([^'"]+)['"]/g,
    /\bimport\s*['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(text)) !== null) out.push(match[1]);
  }
  return out;
}

function relFiles(dir: string, includeTests: boolean): Array<{ rel: string; file: string }> {
  const out: Array<{ rel: string; file: string }> = [];
  for (const file of walk(dir)) {
    const rel = relative(SRC_ROOT, file).split(sep).join(posix.sep);
    if (!includeTests && TEST_PATH_RE.test(rel)) continue;
    out.push({ rel, file });
  }
  return out;
}

describe('config-form import boundaries', () => {
  it('keeps feature-neutral config-form modules free of profile/connection domain imports', () => {
    const forbidden = [
      /components\/connections/,
      /profile-form-helpers/,
      /use-profile-config-form/,
      /stores\/profile-config-core/,
      /^@\/stores$/,
      /^@\/stores\/index$/,
    ];
    const violations: string[] = [];
    for (const { rel, file } of relFiles(CONFIG_FORM_DIR, false)) {
      const text = readFileSync(file, 'utf8');
      for (const specifier of importSpecifiers(text)) {
        if (forbidden.some((re) => re.test(specifier))) {
          violations.push(`${rel}: ${specifier}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('keeps settings/admin from importing components/connections', () => {
    const violations: string[] = [];
    for (const { rel, file } of relFiles(SETTINGS_DIR, true)) {
      const text = readFileSync(file, 'utf8');
      for (const specifier of importSpecifiers(text)) {
        if (specifier.includes('components/connections') || specifier.includes('/connections/')) {
          violations.push(`${rel}: ${specifier}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });
});
