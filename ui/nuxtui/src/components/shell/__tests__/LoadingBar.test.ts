// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';

const mocks = vi.hoisted(() => ({ health: null as any, reading: null as any }));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  mocks.health = reactive({ connection: 'ok' });
  mocks.reading = reactive({ reading: false });
  return { useHealthStore: () => mocks.health, useReadingStore: () => mocks.reading };
});

import LoadingBar from '../LoadingBar.vue';

enableAutoUnmount(afterEach);

async function after(ms: number) {
  await nextTick();
  vi.advanceTimersByTime(ms);
  await nextTick();
}

describe('LoadingBar', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.health.connection = 'ok';
    mocks.reading.reading = false;
  });
  afterEach(() => vi.useRealTimers());

  const shown = (bar: ReturnType<typeof mount>) => bar.find('[data-loading-bar]').exists();

  it('does not show for a quick answer', async () => {
    const bar = mount(LoadingBar);
    mocks.reading.reading = true;
    await after(200);
    mocks.reading.reading = false;
    await after(1000);
    expect(shown(bar)).toBe(false);
  });

  it('shows for a slow answer, says so, and stays long enough to be seen', async () => {
    const bar = mount(LoadingBar);
    mocks.reading.reading = true;
    await after(260);
    expect(shown(bar)).toBe(true);
    expect(bar.find('[role="progressbar"]').attributes('aria-label')).toBe('Loading');
    mocks.reading.reading = false;
    await after(100);
    expect(shown(bar)).toBe(true);
    await after(300);
    expect(shown(bar)).toBe(false);
  });

  it('leaves the word to the connection bar without a connection', async () => {
    const bar = mount(LoadingBar);
    mocks.health.connection = 'lost';
    mocks.reading.reading = true;
    await after(1000);
    expect(shown(bar)).toBe(false);
  });
});
