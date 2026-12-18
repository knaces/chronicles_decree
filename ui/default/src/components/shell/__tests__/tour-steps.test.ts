import { describe, expect, it, vi } from 'vitest';
import {
  TOUR_STEPS,
  nextTourStepId,
  prevTourStepId,
  resolveTourStep,
  resolveTourTarget,
  tourScopeOfRoute,
  tourStepsForRoute,
} from '../tour-steps';
import type { TourStep } from '../tour-steps';

function step(id: string): TourStep {
  return {
    id,
    scope: 'chat',
    title: id,
    body: id,
    selectors: [`[data-step="${id}"]`],
  };
}

describe('tour step registry', () => {
  it('has unique ids and non-empty copy and selectors', () => {
    const ids = TOUR_STEPS.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const entry of TOUR_STEPS) {
      expect(entry.id.trim().length).toBeGreaterThan(0);
      expect(entry.title.trim().length).toBeGreaterThan(0);
      expect(entry.body.trim().length).toBeGreaterThan(0);
      expect(['landing', 'chat']).toContain(entry.scope);
      expect(entry.selectors.length).toBeGreaterThan(0);
      for (const selector of entry.selectors) {
        expect(selector.trim().length).toBeGreaterThan(0);
      }
    }
    expect(ids).toContain('landing-new-chat');
    expect(ids).toContain('landing-explorer');
    expect(ids).toContain('chat-stream');
    expect(ids).toContain('chat-composer');
    expect(ids).toContain('chat-slash');
    expect(ids).toContain('chat-rails');
    expect(ids).toContain('chat-connection');
    expect(ids).toContain('chat-settings');
  });

  it('maps route names to contextual scopes', () => {
    expect(tourScopeOfRoute('landing')).toBe('landing');
    expect(tourScopeOfRoute('chat')).toBe('chat');
    expect(tourScopeOfRoute('settings')).toBeNull();
    expect(tourScopeOfRoute('library')).toBeNull();
    expect(tourScopeOfRoute('popout')).toBeNull();
    expect(tourScopeOfRoute('')).toBeNull();
    expect(tourScopeOfRoute(null)).toBeNull();
    expect(tourScopeOfRoute(undefined)).toBeNull();
  });

  it('filters steps by route scope with contextual ordering', () => {
    expect(tourStepsForRoute('landing').map((entry) => entry.id)).toEqual([
      'landing-new-chat',
      'landing-explorer',
    ]);
    expect(tourStepsForRoute('chat').map((entry) => entry.id)).toEqual([
      'chat-stream',
      'chat-composer',
      'chat-slash',
      'chat-rails',
      'chat-connection',
      'chat-settings',
    ]);
    expect(tourStepsForRoute('chat').every((entry) => entry.scope === 'chat')).toBe(true);
    expect(tourStepsForRoute('settings')).toEqual([]);
    expect(tourStepsForRoute(null)).toEqual([]);
  });
});

describe('tour step selection', () => {
  it('resolves requested ids and falls back to the first step of the scope', () => {
    const steps = [step('a'), step('b'), step('c')];
    expect(resolveTourStep(steps, 'b')?.id).toBe('b');
    expect(resolveTourStep(steps, null)?.id).toBe('a');
    expect(resolveTourStep(steps, 'from-another-scope')?.id).toBe('a');
    expect(resolveTourStep([], 'a')).toBeNull();
    expect(resolveTourStep([], null)).toBeNull();
  });

  it('returns next/prev ids with null at boundaries', () => {
    const steps = [step('a'), step('b'), step('c')];
    expect(nextTourStepId(steps, 'a')).toBe('b');
    expect(nextTourStepId(steps, 'b')).toBe('c');
    expect(nextTourStepId(steps, 'c')).toBeNull();
    expect(prevTourStepId(steps, 'a')).toBeNull();
    expect(prevTourStepId(steps, 'b')).toBe('a');
    expect(prevTourStepId(steps, 'c')).toBe('b');

    // Null/unknown resolves to the first step for navigation boundaries.
    expect(nextTourStepId(steps, null)).toBe('b');
    expect(prevTourStepId(steps, null)).toBeNull();
    expect(nextTourStepId(steps, 'unknown')).toBe('b');
    expect(prevTourStepId(steps, 'unknown')).toBeNull();

    expect(nextTourStepId([], null)).toBeNull();
    expect(prevTourStepId([], null)).toBeNull();
    const single = [step('only')];
    expect(nextTourStepId(single, 'only')).toBeNull();
    expect(prevTourStepId(single, 'only')).toBeNull();
  });
});

describe('resolveTourTarget', () => {
  it('returns the first selector match from the supplied root', () => {
    const first = { id: 'first' } as unknown as Element;
    const second = { id: 'second' } as unknown as Element;
    const querySelector = vi.fn((selector: string) => {
      if (selector === '[data-a]') return first;
      if (selector === '[data-b]') return second;
      return null;
    });
    const root = { querySelector };
    const target = resolveTourTarget(['[data-a]', '[data-b]'], root);
    expect(target).toBe(first);
    expect(querySelector).toHaveBeenCalledTimes(1);
    expect(querySelector).toHaveBeenCalledWith('[data-a]');
  });

  it('returns null when no selector matches and tries them in order', () => {
    const second = { id: 'second' } as unknown as Element;
    const querySelector = vi.fn((selector: string) =>
      selector === '[data-b]' ? second : null,
    );
    const root = { querySelector };
    expect(resolveTourTarget(['[data-a]', '[data-b]', '[data-c]'], root)).toBe(second);
    expect(querySelector.mock.calls.map(([selector]) => selector)).toEqual([
      '[data-a]',
      '[data-b]',
    ]);
    expect(resolveTourTarget(['[missing]'], root)).toBeNull();
  });

  it('returns null without a root when document is unavailable', () => {
    expect(typeof document).toBe('undefined');
    expect(resolveTourTarget(['section[aria-label="New chat"]'])).toBeNull();
  });
});
