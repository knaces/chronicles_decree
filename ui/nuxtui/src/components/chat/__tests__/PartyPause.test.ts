// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PartyPauseButton from '../PartyPauseButton.vue';
import PartyPausedTag from '../PartyPausedTag.vue';

const mocks = vi.hoisted(() => ({ party: null as any }));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  mocks.party = reactive({ view: null as any, running: false, brakes: { cutOnPause: false }, toggle: null as any, resume: null as any });
  return { usePartyRunStore: () => mocks.party };
});

enableAutoUnmount(afterEach);

const show = (view: object, running: boolean) => Object.assign(mocks.party, { view, running });
const press = (init: KeyboardEventInit = {}, target: EventTarget = document.body): KeyboardEvent => {
  const event = new KeyboardEvent('keydown', { key: ' ', ctrlKey: true, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
};

describe('pause of a party chat', () => {
  beforeEach(() => Object.assign(mocks.party, { toggle: vi.fn(), resume: vi.fn() }));

  it('says what a press does, and leaves the focus where it is', async () => {
    show({ state: 'gap', name: 'Bob' }, true);
    const button = mount(PartyPauseButton);
    expect(button.text()).toBe('Pause');
    expect(button.attributes('title')).toContain('(Ctrl+Space)');
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    button.element.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    await button.trigger('click');
    expect(mocks.party.toggle).toHaveBeenCalledOnce();
    for (const [view, label] of [
      [{ state: 'idle' }, 'Start'],
      [{ state: 'paused', reason: 'user' }, 'Go on'],
      [{ state: 'paused', reason: 'your_turn' }, 'Next reply'],
    ] as const) {
      show(view, false);
      await flushPromises();
      expect(button.text()).toBe(label);
    }
  });

  it('switches once on Ctrl+Space in a text box, and types nothing however long it is held', () => {
    show({ state: 'gap', name: 'Bob' }, true);
    mount(PartyPauseButton);
    const box = document.body.appendChild(document.createElement('textarea'));
    expect(press({}, box).defaultPrevented).toBe(true);
    expect(press({ repeat: true }, box).defaultPrevented).toBe(true);
    expect(mocks.party.toggle).toHaveBeenCalledOnce();
    expect(press({ ctrlKey: false }, box).defaultPrevented).toBe(false);
    expect(mocks.party.toggle).toHaveBeenCalledOnce();
    box.remove();
  });

  it('floats a tag from the press on pause until the members go on', async () => {
    show({ state: 'writing', name: 'Bob', pausing: false }, true);
    const tag = mount(PartyPausedTag);
    const shown = () => tag.find('[data-party-paused-tag]');
    expect(shown().exists()).toBe(false);
    show({ state: 'writing', name: 'Bob', pausing: true }, false);
    await flushPromises();
    expect(shown().text()).toBe('Pausing after this reply');
    show({ state: 'paused', reason: 'user', name: 'Bob' }, false);
    await flushPromises();
    expect(shown().text()).toBe('Paused');
    await shown().trigger('click');
    expect(mocks.party.resume).toHaveBeenCalledOnce();
    show({ state: 'paused', reason: 'your_turn', name: 'Bob' }, false);
    await flushPromises();
    expect(shown().exists()).toBe(false);
  });
});
