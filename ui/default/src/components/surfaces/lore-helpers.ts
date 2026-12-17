import type { EntryRecord } from '@/contracts/wire.generated';
import { prettyJson, truncateText } from './surface-utils';

// Pure helpers for reading raw lorebook EntryRecord specs in surface panels.
// Spec fields follow the server lore.Spec JSON shape (all optional guards).

export interface LoreSpecView {
  description: string;
  enabled: boolean | null;
  transient: boolean;
  ignoreBudget: boolean;
  priority: number | null;
  keywords: string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readKeywords(spec: Record<string, unknown>): string[] {
  const match = spec.match;
  if (!isPlainObject(match)) return [];
  const keyword = match.keyword;
  if (!isPlainObject(keyword)) return [];
  const list = keyword.list;
  if (!Array.isArray(list)) return [];
  return list.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0);
}

export function loreSpecView(spec: unknown): LoreSpecView {
  const record = isPlainObject(spec) ? spec : {};
  const enabled = typeof record.enabled === 'boolean' ? record.enabled : null;
  const priority = typeof record.priority === 'number' ? record.priority : null;
  return {
    description: typeof record.description === 'string' ? record.description : '',
    enabled,
    transient: record.transient === true,
    ignoreBudget: record.ignore_budget === true,
    priority,
    keywords: readKeywords(record),
  };
}

export function loreEntryTitle(entry: EntryRecord): string {
  return entry.key.length > 0 ? entry.key : entry.id;
}

export function loreEntryKeywords(entry: EntryRecord): string {
  const keywords = loreSpecView(entry.spec).keywords;
  return keywords.length > 0 ? keywords.join(', ') : 'none';
}

export function loreEntryPreview(entry: EntryRecord, max = 150): string {
  const view = loreSpecView(entry.spec);
  const body = view.description.length > 0 ? view.description : prettyJson(entry.spec);
  return truncateText(body, max);
}
