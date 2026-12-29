// Pure entity identity/display/conflict helpers shared by stores, components,
// and the shared layer. No store/DOM/network access so every rule is testable
// in isolation.

import { isRecord } from './json';

// --- Display names / identity prefix ---------------------------------------

export const IDENTITY_PREFIX_RE = /^[0-9@A-Z]{3,4}_/;

/** Server display name: `display_name`, else the canonical name with its date code stripped. */
export function entityDisplayName(record: {
  name?: unknown;
  display_name?: unknown;
}): string {
  const display = typeof record.display_name === 'string' ? record.display_name.trim() : '';
  if (display.length > 0) return display;
  const raw = typeof record.name === 'string' ? record.name.trim() : '';
  if (raw.length === 0) return '';
  return raw.replace(IDENTITY_PREFIX_RE, '').trim();
}

/** What its author wrote about a definition; empty without. Never part of a prompt. */
export function creatorsNotes(record: unknown): string {
  if (!isRecord(record)) return '';
  const note = record.note ?? (isRecord(record.data) ? record.data.note : undefined);
  return typeof note === 'string' ? note.trim() : '';
}

/** What a picker of definitions searches, their creator's notes included. */
export const PICKER_FIELDS = ['label', 'description'];

/**
 * Primary identity carried by an entity record: `id` when present and non-empty,
 * otherwise the name key used by name-addressed records such as secrets.
 */
export function entityRecordId(value: unknown): string | null {
  if (!isRecord(value)) return null;
  if (typeof value.id === 'string' && value.id.length > 0) return value.id;
  if (typeof value.name === 'string' && value.name.length > 0) return value.name;
  return null;
}

/**
 * True when a conflict `current` describes a different entity (duplicate name
 * or shortcut collision), rather than this entity's newer server revision.
 */
export function isForeignConflict(current: unknown, entityId: string): boolean {
  const id = entityRecordId(current);
  return id !== null && id !== entityId;
}
