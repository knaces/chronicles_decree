// @vitest-environment happy-dom
import { reactive } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { expect, it, vi } from 'vitest';
import { mountInApp } from '@/components/container/__tests__/mount';

const jobs = reactive({ activeItems: [] as { chatId: string | null }[], unseenFailures: [] as unknown[] });
vi.mock('@/stores', () => ({ useJobsStore: () => jobs }));

import OtherWorkButton from '../OtherWorkButton.vue';

it('counts only work outside the open chat, and is gone without any', async () => {
  jobs.activeItems = [{ chatId: 'c1' }];
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:any(.*)', component: { template: '<i />' } }] });
  const app = mountInApp(OtherWorkButton, { props: { chatId: 'c1' }, plugins: [router] });
  expect(app.find('[data-other-work]').exists()).toBe(false);
  jobs.activeItems = [{ chatId: 'c1' }, { chatId: 'c2' }, { chatId: null }];
  jobs.unseenFailures = [{}];
  await app.vm.$nextTick();
  expect(app.find('[data-other-work]').text()).toBe('2 running, 1 failed');
  expect(app.find('[data-other-work]').attributes('href')).toBe('/activity');
});
