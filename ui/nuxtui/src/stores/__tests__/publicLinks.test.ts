import { createPinia, setActivePinia } from 'pinia';
import { expect, it, vi } from 'vitest';
import { usePublicLinksStore } from '../publicLinks';

const api = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn(), revoke: vi.fn() }));
vi.mock('@/sync', () => ({ sync: { publicLinks: api } }));
vi.mock('../step-up', () => ({ withStepUp: (call: () => unknown) => call() }));

it.each(['create', 'revoke'])('keeps a %s that completes during a list read', async (action) => {
  setActivePinia(createPinia());
  const store = usePublicLinksStore();
  const link = { id: 'a' };
  const old = { allowed: true, links: action === 'create' ? [] : [link] };
  const fresh = { allowed: true, links: action === 'create' ? [link] : [] };
  api.list.mockResolvedValueOnce(old);
  await store.load();
  let release!: (snapshot: typeof old) => void;
  api.list.mockReturnValueOnce(new Promise<typeof old>((resolve) => { release = resolve; }))
    .mockResolvedValue(fresh);
  const pending = store.load();
  if (action === 'create') {
    api.create.mockResolvedValueOnce({ link, path: '/a' });
    await store.create({ kind: 'chat', owner_id: 'chat', media_id: 'a' });
  } else {
    await store.revoke('a');
  }
  release(old);
  await pending;
  expect(store.links).toEqual(fresh.links);
});
