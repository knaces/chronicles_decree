import { describe, expect, it } from 'vitest';
import { TEXT_JOB_KINDS, isTextJobKind, jobKindFor } from '../jobs';

describe('jobKindFor', () => {
  it('maps action/operation types to server job kinds', () => {
    expect(jobKindFor('send')).toBe('reply');
    expect(jobKindFor('regenerate')).toBe('regenerate');
    expect(jobKindFor('continue')).toBe('continue');
    expect(jobKindFor('party')).toBe('regenerate');
    expect(jobKindFor('party', { member_ids: ['1'] })).toBe('reply');
    expect(jobKindFor('party', { world: true })).toBe('reply');
    expect(jobKindFor('image')).toBe('image');
    expect(jobKindFor('image.regenerate')).toBe('image');
    expect(jobKindFor('image.generate')).toBe('entity_image');
    expect(jobKindFor('card')).toBe('guided');
  });

  it('falls back to reply for cancel, default, and unknown types (no cancel job kind)', () => {
    expect(jobKindFor('cancel')).toBe('reply');
    expect(jobKindFor('default')).toBe('reply');
    expect(jobKindFor('')).toBe('reply');
    expect(jobKindFor('mystery')).toBe('reply');
  });
});

describe('isTextJobKind', () => {
  it('matches only reply, continue, and regenerate', () => {
    expect(TEXT_JOB_KINDS).toEqual(['reply', 'continue', 'regenerate']);
    for (const kind of TEXT_JOB_KINDS) expect(isTextJobKind(kind)).toBe(true);
    expect(isTextJobKind('party')).toBe(false);
    expect(isTextJobKind('cancel')).toBe(false);
    expect(isTextJobKind('image')).toBe(false);
    expect(isTextJobKind('entity_image')).toBe(false);
    expect(isTextJobKind('guided')).toBe(false);
    expect(isTextJobKind('mystery')).toBe(false);
  });
});
