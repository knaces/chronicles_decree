import { describe, expect, it } from 'vitest';
import type { EntryRecord } from '@/contracts/wire.generated';
import { formatTimestamp, jobQueueDetail } from '../surface-utils';
import {
  loreEntryKeywords,
  loreEntryPreview,
  loreEntryTitle,
  loreSpecView,
} from '../lore-helpers';

describe('surface-utils', () => {
  it('formats numeric server timestamps and empty values', () => {
    const ms = 1700000000000;
    expect(formatTimestamp(ms)).toBe(new Date(ms).toLocaleString());
    expect(formatTimestamp(0)).toBe('n/a');
    expect(formatTimestamp(Number.NaN)).toBe('n/a');
    expect(formatTimestamp(null)).toBe('n/a');
    expect(formatTimestamp(undefined)).toBe('n/a');
  });

  it('derives job queue detail from real phase and priority fields', () => {
    expect(jobQueueDetail({ phase: 'queued', priority: 5 })).toBe('queued - priority 5');
    expect(jobQueueDetail({ phase: 'streaming', priority: 0 })).toBe('streaming');
    expect(jobQueueDetail({ phase: '', priority: 2 })).toBe('priority 2');
    expect(jobQueueDetail({})).toBeNull();
  });
});

describe('lore-helpers', () => {
  it('reads guarded lore spec fields and malformed specs', () => {
    const view = loreSpecView({
      enabled: false,
      description: 'The gate is sealed.',
      transient: true,
      ignore_budget: true,
      priority: 7,
      match: { keyword: { list: ['gate', 'seal', 42] } },
    });
    expect(view).toEqual({
      description: 'The gate is sealed.',
      enabled: false,
      transient: true,
      ignoreBudget: true,
      priority: 7,
      keywords: ['gate', 'seal'],
    });

    const empty = loreSpecView('not-an-object');
    expect(empty).toEqual({
      description: '',
      enabled: null,
      transient: false,
      ignoreBudget: false,
      priority: null,
      keywords: [],
    });
  });

  it('derives entry titles, keywords, and previews safely', () => {
    const entry: EntryRecord = {
      id: 'e1',
      book_id: 'b1',
      key: 'Gate',
      position: 0,
      revision: 1,
      spec: { description: 'A sealed gate.', match: { keyword: { list: ['gate'] } } },
      created_at: 1,
      updated_at: 2,
    };
    expect(loreEntryTitle(entry)).toBe('Gate');
    expect(loreEntryKeywords(entry)).toBe('gate');
    expect(loreEntryPreview(entry)).toBe('A sealed gate.');

    const malformed = { ...entry, key: '', spec: { transient: true } };
    expect(loreEntryTitle(malformed)).toBe('e1');
    expect(loreEntryKeywords(malformed)).toBe('none');
    expect(loreEntryPreview(malformed)).toContain('transient');
  });
});
