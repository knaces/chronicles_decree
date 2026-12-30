// A look as a file, in the bundle shape every export has:
// `{format, version, kind: 'look', items: [look]}`.
import { BUNDLE_FORMAT, BUNDLE_VERSION } from '@/components/library/import/import-helpers';
import { CUSTOM_CSS_MAX } from '@/shared/appearance';
import { isRecord } from '@/shared/json';
import { parseSavedLook } from '@/shared/saved-looks';
import type { SavedLook } from '@/shared/saved-looks';

const KIND = 'look';

export function lookFile(look: SavedLook): unknown {
  return { format: BUNDLE_FORMAT, version: BUNDLE_VERSION, kind: KIND, items: [look] };
}

export function parseLookFile(text: string): { look: SavedLook; error: null } | { look: null; error: string } {
  const fail = (error: string) => ({ look: null, error });
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return fail('This file is not valid JSON.');
  }
  if (!isRecord(raw) || raw.format !== BUNDLE_FORMAT || raw.kind !== KIND || !Array.isArray(raw.items)) {
    return fail('This file holds no look. Choose one that Export made here.');
  }
  if (raw.version !== BUNDLE_VERSION) return fail('This file was made by another version of the app.');
  const item: unknown = raw.items[0];
  // Cut off in the middle, the rules could do something else than their author meant.
  if (isRecord(item) && typeof item.customCss === 'string' && item.customCss.length > CUSTOM_CSS_MAX) {
    return fail(`The custom CSS in this file is longer than ${CUSTOM_CSS_MAX} characters.`);
  }
  const look = parseSavedLook(item);
  return look ? { look, error: null } : fail('The look in this file cannot be read.');
}
