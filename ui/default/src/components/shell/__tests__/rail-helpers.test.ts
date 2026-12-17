import { describe, expect, it } from 'vitest';
import {
  railIconKey,
  railSideCount,
  railSideLive,
  railSignals,
  railTabTooltip,
} from '../rail-helpers';

describe('rail tab helpers', () => {
  const signals = railSignals({
    partyMembers: 2,
    starredNotes: 3,
    queuedJobs: 1,
    activeJobs: 2,
    images: 4,
    generating: true,
    imageJobsActive: true,
    dirtySurfaces: { lore: true },
  });

  it('derives count, live, and dirty signals per declared surface', () => {
    expect(signals.party).toEqual({ count: 2, live: true, dirty: false });
    expect(signals.lore).toEqual({ count: 3, live: true, dirty: true });
    expect(signals.queue).toEqual({ count: 1, live: true, dirty: false });
    expect(signals.notifications).toEqual({ count: 2, live: true, dirty: false });
    expect(signals.media).toEqual({ count: 4, live: true, dirty: false });
  });

  it('sums side badge counts and live state per rail tab set', () => {
    expect(railSideCount('left', signals, ['party', 'lore', 'queue'])).toBe(6);
    expect(railSideCount('right', signals, ['notifications', 'media'])).toBe(6);
    expect(railSideLive(signals, ['notifications', 'media'])).toBe(true);
    const idle = railSignals({
      partyMembers: 0,
      starredNotes: 0,
      queuedJobs: 0,
      activeJobs: 0,
      images: 0,
      generating: false,
      imageJobsActive: false,
    });
    expect(railSideCount('left', idle, ['party', 'lore', 'queue'])).toBe(0);
    expect(railSideLive(idle, ['party', 'lore', 'queue'])).toBe(false);
  });

  it('builds tooltips and icon keys', () => {
    expect(railTabTooltip('Lore', signals.lore)).toBe('Lore (3) - active - unsaved changes');
    expect(railTabTooltip('Party', signals.party)).toBe('Party (2) - active');
    expect(railTabTooltip('Notifications', undefined)).toBe('Notifications');
    expect(railIconKey('party')).toBe('party');
    expect(railIconKey('media')).toBe('media');
    expect(railIconKey('other')).toBe('default');
  });
});
