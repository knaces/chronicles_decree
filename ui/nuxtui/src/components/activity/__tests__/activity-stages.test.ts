import { describe, expect, it } from 'vitest';
import { activityStagesLabel } from '../activity-helpers';
import type { ActivityJobDoc } from '../activity-helpers';

const job = (extra: Partial<ActivityJobDoc>) =>
  ({ id: 'j1', kind: 'party', state: 'running', localUpdatedAt: 1, ...extra }) as ActivityJobDoc;

describe('activityStagesLabel', () => {
  it('counts replies only for jobs with several stages', () => {
    expect(activityStagesLabel(job({ stages_total: 3, stages_committed: 1 }))).toBe(
      '1 of 3 replies done',
    );
    expect(activityStagesLabel(job({ stages_total: 1 }))).toBeNull();
    expect(activityStagesLabel(job({}))).toBeNull();
  });
});
