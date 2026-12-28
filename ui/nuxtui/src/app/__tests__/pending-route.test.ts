import { describe, expect, it } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import { followPendingRoute, pendingPath } from '../pending-route';

const page = { template: '<div />' };

function setup() {
  const opened: Record<string, (ok: boolean) => void> = {};
  const slow = (name: string) => () =>
    new Promise<typeof page>((resolve, reject) => {
      opened[name] = (ok) => (ok ? resolve(page) : reject(new Error('no page')));
    });
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: page },
      { path: '/a', component: slow('a') },
      { path: '/b', component: slow('b') },
      { path: '/refused', component: page },
      { path: '/back', component: page, beforeEnter: () => '/' },
    ],
  });
  router.beforeEach((to) => to.path !== '/refused');
  followPendingRoute(router);
  return { router, opened };
}

const settle = () => new Promise((resolve) => setTimeout(resolve));

describe('pending route', () => {
  it('names the clicked page until it is there', async () => {
    const { router, opened } = setup();
    await router.push('/');
    expect(pendingPath.value).toBeNull();
    const going = router.push('/a');
    await settle();
    expect(pendingPath.value).toBe('/a');
    opened.a!(true);
    await going;
    expect(pendingPath.value).toBeNull();
  });

  it('follows the newest of two quick clicks', async () => {
    const { router, opened } = setup();
    await router.push('/');
    const first = router.push('/a');
    await settle();
    const second = router.push('/b');
    await settle();
    opened.a!(true);
    await first;
    expect(pendingPath.value).toBe('/b');
    opened.b!(true);
    await second;
    expect(pendingPath.value).toBeNull();
  });

  it('ends when the page fails to load, is refused, or leads back here', async () => {
    const { router, opened } = setup();
    await router.push('/');
    const failing = router.push('/a').catch(() => 'failed');
    await settle();
    opened.a!(false);
    expect(await failing).toBe('failed');
    expect(pendingPath.value).toBeNull();
    await router.push('/refused');
    expect(pendingPath.value).toBeNull();
    await router.push('/back');
    expect(pendingPath.value).toBeNull();
  });
});
