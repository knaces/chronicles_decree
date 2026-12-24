// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick, ref } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';

const mocks = vi.hoisted(() => ({ chats: null as any }));

vi.mock('@/stores', () => {
  mocks.chats = { error: null, update: vi.fn(), clearError: vi.fn() };
  return { useChatsStore: () => mocks.chats };
});

import ChatRenameDialog from '../ChatRenameDialog.vue';

enableAutoUnmount(afterEach);

beforeEach(() => {
  mocks.chats.error = null;
  mocks.chats.update.mockReset();
  mocks.chats.clearError.mockReset();
});

async function openDialog() {
  const open = ref(false);
  mount(UApp, {
    props: { toaster: null },
    slots: {
      default: () =>
        h(ChatRenameDialog, {
          open: open.value,
          'onUpdate:open': (next: boolean) => (open.value = next),
          chatId: 'c1',
          name: 'Old name',
          revision: 3,
        }),
    },
    attachTo: document.body,
  });
  open.value = true;
  await nextTick();
  await flushPromises();
  return open;
}

async function submit(name: string): Promise<void> {
  const input = document.body.querySelector<HTMLInputElement>('[data-chat-rename-input]')!;
  input.value = name;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await nextTick();
  document.body
    .querySelector('[data-chat-rename]')!
    .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await flushPromises();
}

describe('ChatRenameDialog', () => {
  it('starts from the current name and closes after a trimmed rename', async () => {
    mocks.chats.update.mockResolvedValue({ id: 'c1' });
    const open = await openDialog();
    const input = document.body.querySelector<HTMLInputElement>('[data-chat-rename-input]')!;
    expect(input.value).toBe('Old name');
    await submit('  New name ');
    expect(mocks.chats.update).toHaveBeenCalledWith('c1', 'New name', 3);
    expect(open.value).toBe(false);
  });

  it('stays open with an inline error on failure and ignores a blank name', async () => {
    mocks.chats.update.mockImplementation(async () => {
      mocks.chats.error = { message: 'Name taken' };
      return null;
    });
    const open = await openDialog();
    await submit('   ');
    expect(mocks.chats.update).not.toHaveBeenCalled();
    await submit('Other');
    expect(open.value).toBe(true);
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain('Name taken');
    expect(mocks.chats.clearError).toHaveBeenCalled();
  });
});
