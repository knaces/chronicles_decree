// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import NotFoundView from '../NotFoundView.vue';

enableAutoUnmount(afterEach);

describe('NotFoundView', () => {
  it('renders a contextual empty state and returns to Chats', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/:pathMatch(.*)*', component: NotFoundView },
        { path: '/', component: { template: '<div>Chats</div>' } },
      ],
    });
    await router.push('/missing?from=test');
    await router.isReady();
    const app = mount(NotFoundView, { global: { plugins: [router] } });

    expect(app.find('main[data-view="not-found"]').exists()).toBe(true);
    expect(app.get('h1').text()).toBe('Page not found');
    expect(app.text()).toContain('/missing?from=test');

    await app.get('button').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.path).toBe('/');
  });
});
