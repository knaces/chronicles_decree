// Client mirror of server identity naming: canonical `<code>[<slot>]_<display>`
// where code is the 3-char base36 UTC day code for `created_date` (YYYY-MM-DD,
// 2000-2099). Pure helpers for stores, editors, and tests; the server remains
// the naming authority.

const CANONICAL_PREFIX_RE = /^[0-9@A-Z]{3,4}_/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const BASE36_DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const CODE_WIDTH = 3;
const MIN_YEAR = 2000;
const MAX_YEAR = 2099;
const DAYS_PER_YEAR = 366;
const MS_PER_DAY = 86_400_000;
const CANONICAL_DRAFT_KINDS: readonly string[] = ['universes', 'characters', 'lorebooks'];

/** Helper copy shared by display name + date picker editors. */
export const CANONICAL_NAME_HELP =
  'Display names appear in lists and prompts; the creation date is stored as the leading date code. Display names cannot start with a date code-like prefix.';

/** Validation message when a display name looks like a canonical date-code prefix. */
export const CANONICAL_DISPLAY_PREFIX_ERROR =
  'Display name cannot start with a date code-like prefix (reserved <code>_ prefix)';

export function hasCanonicalPrefix(name: string): boolean {
  return CANONICAL_PREFIX_RE.test(name);
}

/** Remove a leading `<code>[<slot>]_` canonical prefix; plain names stay intact. */
export function stripCanonicalPrefix(name: string): string {
  return name.replace(CANONICAL_PREFIX_RE, '');
}

/** Leading canonical code without the separator, or '' when absent. */
export function canonicalCodeOf(name: string): string {
  const match = CANONICAL_PREFIX_RE.exec(name);
  return match ? match[0].slice(0, -1) : '';
}

/** Client validation for a display name starting with a reserved prefix. */
export function canonicalDisplayError(name: unknown): string | null {
  if (typeof name !== 'string') return null;
  return hasCanonicalPrefix(name.trim()) ? CANONICAL_DISPLAY_PREFIX_ERROR : null;
}

function parseBase36(input: string): number | null {
  let value = 0;
  for (const char of input) {
    const index = BASE36_DIGITS.indexOf(char);
    if (index < 0) return null;
    value = value * 36 + index;
  }
  return value;
}

function base36(value: number, width: number): string {
  if (value <= 0) return '0'.repeat(width);
  let remaining = value;
  let out = '';
  while (remaining > 0) {
    out = (BASE36_DIGITS[remaining % 36] as string) + out;
    remaining = Math.floor(remaining / 36);
  }
  return out.padStart(width, '0');
}

function utcDate(year: number, month: number, day: number): Date | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date;
}

function formatUtcIsoDate(date: Date): string {
  const year = String(date.getUTCFullYear()).padStart(4, '0');
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function dateCodeForParts(year: number, month: number, day: number): string | null {
  if (year < MIN_YEAR || year > MAX_YEAR) return null;
  const date = utcDate(year, month, day);
  if (!date) return null;
  const start = Date.UTC(year, 0, 1);
  const dayOfYear = Math.floor((date.getTime() - start) / MS_PER_DAY) + 1;
  return base36((year % 100) * DAYS_PER_YEAR + dayOfYear, CODE_WIDTH);
}

/** Decode a canonical date code (first 3 chars, duplicate slot ignored) to YYYY-MM-DD. */
export function dateCodeToIsoDate(code: string): string | null {
  if (typeof code !== 'string' || code.length < CODE_WIDTH) return null;
  const value = parseBase36(code.slice(0, CODE_WIDTH));
  if (value === null || value <= 0) return null;
  let year = Math.floor(value / DAYS_PER_YEAR);
  let day = value % DAYS_PER_YEAR;
  if (day === 0) {
    year -= 1;
    day = DAYS_PER_YEAR;
  }
  if (year < 0 || year > 99 || day < 1 || day > DAYS_PER_YEAR) return null;
  const actualYear = MIN_YEAR + year;
  const date = new Date(Date.UTC(actualYear, 0, 1));
  date.setUTCDate(date.getUTCDate() + day - 1);
  if (date.getUTCFullYear() !== actualYear) return null;
  return formatUtcIsoDate(date);
}

/** Encode a real, representable YYYY-MM-DD created_date (2000-2099) as a date code. */
export function dateCodeForIsoDate(iso: string): string | null {
  if (typeof iso !== 'string' || !ISO_DATE_RE.test(iso)) return null;
  const [yearRaw, monthRaw, dayRaw] = iso.split('-');
  const code = dateCodeForParts(Number(yearRaw), Number(monthRaw), Number(dayRaw));
  if (!code) return null;
  return dateCodeToIsoDate(code) === iso ? code : null;
}

export function isValidIsoDate(iso: string): boolean {
  return dateCodeForIsoDate(iso) !== null;
}

/** Derive created_date from a canonical name's leading date code, or ''. */
export function isoDateFromCanonicalName(name: string): string {
  if (typeof name !== 'string') return '';
  const code = canonicalCodeOf(name);
  if (code.length < CODE_WIDTH) return '';
  return dateCodeToIsoDate(code) ?? '';
}

/** Today's UTC date as YYYY-MM-DD (matches the server's date-code clock). */
export function todayIsoDate(now: Date = new Date()): string {
  return formatUtcIsoDate(now);
}

/** Local-midnight Date for a DatePicker model (avoids UTC offset day shifts). */
export function localDateFromIsoDate(iso: string): Date | null {
  if (!isValidIsoDate(iso)) return null;
  const [year, month, day] = iso.split('-').map(Number) as [number, number, number];
  return new Date(year, month - 1, day);
}

/** Format a DatePicker value using local calendar components as YYYY-MM-DD. */
export function isoDateFromDate(value: Date | null | undefined): string {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) return '';
  const year = String(value.getFullYear()).padStart(4, '0');
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export interface CanonicalDraftOptions {
  /** New drafts default their created_date to today when otherwise absent. */
  isNew?: boolean;
}

/**
 * Normalize a card/sheet/book draft value: strip the canonical prefix from
 * `name`/`display_name` (both baseline and value stay comparable) and fill
 * `created_date` from the DTO field or the canonical date code. Non-canonical
 * collection kinds pass through unchanged.
 */
export function normalizeCanonicalDraftValue<T extends Record<string, unknown>>(
  kind: string,
  value: T,
  options: CanonicalDraftOptions = {},
): T {
  if (!CANONICAL_DRAFT_KINDS.includes(kind)) return value;
  const rawName = typeof value.name === 'string' ? value.name : '';
  const rawDisplay = typeof value.display_name === 'string' ? value.display_name : '';
  const nameSource = rawName.trim().length > 0 ? rawName : rawDisplay;
  const cleanName = stripCanonicalPrefix(nameSource);
  const cleanDisplay = stripCanonicalPrefix(rawDisplay.trim().length > 0 ? rawDisplay : nameSource);
  const rawDate = typeof value.created_date === 'string' ? value.created_date.trim() : '';
  let createdDate = rawDate;
  if (!isValidIsoDate(createdDate)) {
    const derived = isoDateFromCanonicalName(rawName) || isoDateFromCanonicalName(rawDisplay);
    if (derived) createdDate = derived;
    else if (createdDate.length === 0 && options.isNew) createdDate = todayIsoDate();
  }
  return { ...value, name: cleanName, display_name: cleanDisplay, created_date: createdDate };
}
