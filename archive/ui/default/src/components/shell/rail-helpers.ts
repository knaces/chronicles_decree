// Pure rail tab helpers: badge/live/dirty signals and rail side totals shared
// by RailPanel and the chat context strip. No Vue/store runtime imports.
import type { SurfaceHost } from '@/surfaces/types';

export interface RailSignal {
  count: number;
  live: boolean;
  dirty: boolean;
}

export interface RailSignalInput {
  partyMembers: number;
  starredNotes: number;
  queuedJobs: number;
  activeJobs: number;
  images: number;
  generating: boolean;
  imageJobsActive: boolean;
  dirtySurfaces?: Readonly<Record<string, boolean>>;
}

export type RailSignals = Record<string, RailSignal>;

/** Build per-surface rail signals from the current workspace/store state. */
export function railSignals(input: RailSignalInput): RailSignals {
  const dirty = input.dirtySurfaces ?? {};
  return {
    party: {
      count: input.partyMembers,
      live: input.generating,
      dirty: dirty.party === true,
    },
    lore: {
      count: input.starredNotes,
      live: input.generating,
      dirty: dirty.lore === true,
    },
    queue: {
      count: input.queuedJobs,
      live: input.activeJobs > 0,
      dirty: dirty.queue === true,
    },
    notifications: {
      count: input.activeJobs,
      live: input.activeJobs > 0,
      dirty: dirty.notifications === true,
    },
    media: {
      count: input.images,
      live: input.imageJobsActive,
      dirty: dirty.media === true,
    },
  };
}

/** Total badge count for a rail side (sum of the side's declared tab counts). */
export function railSideCount(
  side: 'left' | 'right',
  signals: RailSignals,
  tabIds: readonly string[],
): number {
  let total = 0;
  for (const id of tabIds) total += signals[id]?.count ?? 0;
  return total;
}

/** True when any tab on the side has live activity. */
export function railSideLive(signals: RailSignals, tabIds: readonly string[]): boolean {
  return tabIds.some((id) => signals[id]?.live === true);
}

/** Icon key mapped to the design icon surface in the rail component. */
export function railIconKey(surfaceId: string): 'party' | 'lore' | 'queue' | 'notifications' | 'media' | 'default' {
  switch (surfaceId) {
    case 'party':
    case 'lore':
    case 'queue':
    case 'notifications':
    case 'media':
      return surfaceId;
    default:
      return 'default';
  }
}

/** Tooltip text for a collapsed rail tab (label plus count when present). */
export function railTabTooltip(label: string, signal: RailSignal | undefined): string {
  if (!signal) return label;
  const parts = [label];
  if (signal.count > 0) parts.push(`(${signal.count})`);
  if (signal.live) parts.push('- active');
  if (signal.dirty) parts.push('- unsaved changes');
  return parts.join(' ');
}

/** Resolve the declared rail host string for a side (local alias keeps this module pure). */
export function sideHost(side: 'left' | 'right'): SurfaceHost {
  return side === 'left' ? 'rail-left' : 'rail-right';
}
