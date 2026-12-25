import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, reactive } from 'vue';

const h = vi.hoisted(() => ({
  route: { name: 'chat' },
  add: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  copy: vi.fn(),
  drafts: null as any,
}));

vi.mock('vue-router', () => ({ useRoute: () => h.route,
  useRouter: () => ({ currentRoute: { get value() { return h.route; } } }) }));
vi.mock('@nuxt/ui/composables/useToast', () => ({
  useToast: () => ({ add: h.add, update: h.update, remove: h.remove }),
}));
vi.mock('@/components/context/context-helpers', () => ({ copyToClipboard: h.copy }));
vi.mock('@/stores', () => ({ useUnsentDraftsStore: () => h.drafts }));

import { useUnsentDraftsNotice } from '../unsent-drafts';

let scope: ReturnType<typeof effectScope>;
const install = (): void => scope.run(() => useUnsentDraftsNotice());

beforeEach(() => {
  vi.clearAllMocks();
  h.route.name = 'chat';
  h.drafts = reactive({
    stranded: [{ chatId: 'c1', text: 'the text' }],
    settle: vi.fn(async () => undefined),
  });
  scope = effectScope();
});
afterEach(() => scope.stop());

describe('useUnsentDraftsNotice', () => {
  it('shows the text until it is copied, and keeps it when copying fails', async () => {
    install();
    expect(h.add).toHaveBeenCalledTimes(1);
    const shown = h.add.mock.calls[0]![0];
    expect(shown).toMatchObject({ description: 'the text', duration: 0 });
    h.copy.mockResolvedValueOnce(false);
    shown.actions[0].onClick();
    await vi.waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
    expect(h.drafts.settle).not.toHaveBeenCalled();
    h.copy.mockResolvedValueOnce(true);
    shown.actions[0].onClick();
    await vi.waitFor(() => expect(h.drafts.settle).toHaveBeenCalledWith('c1'));
    expect(h.copy).toHaveBeenLastCalledWith('the text');
    h.drafts.stranded = [];
    await nextTick();
    expect(h.remove).toHaveBeenCalledWith(shown.id);
  });

  it('settles when closed and stays quiet in popouts', () => {
    install();
    h.add.mock.calls[0]![0]['onUpdate:open'](false);
    expect(h.drafts.settle).toHaveBeenCalledWith('c1');
    h.add.mockClear();
    h.route.name = 'popout';
    install();
    expect(h.add).not.toHaveBeenCalled();
  });
});
