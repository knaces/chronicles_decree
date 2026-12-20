// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import {
  getChatPanelDrawerSide,
  getChatPanelDrawerTrigger,
  nextDrawerSide,
  resetChatPanelDrawer,
  restoreClosedDrawerFocus,
  useChatPanelDrawer,
} from '../chat-panel-drawer';

function button(attributes: Record<string, string> = {}): HTMLButtonElement {
  const element = document.createElement('button');
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  document.body.appendChild(element);
  return element;
}

async function flushUi(): Promise<void> {
  await nextTick();
  await nextTick();
}

beforeEach(() => {
  document.body.innerHTML = '';
  resetChatPanelDrawer();
});

afterEach(() => {
  resetChatPanelDrawer();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('chat panel drawer focus state', () => {
  it('keeps the pure single-active toggle semantics', () => {
    expect(nextDrawerSide(null, 'left')).toBe('left');
    expect(nextDrawerSide('left', 'left')).toBeNull();
    expect(nextDrawerSide('left', 'right')).toBe('right');
    expect(nextDrawerSide('right', 'right')).toBeNull();
  });

  it('stores {side, triggerEl} on open and restores the connected trigger on close', async () => {
    const trigger = button();
    const drawer = useChatPanelDrawer();
    drawer.openDrawer('left', trigger);
    expect(getChatPanelDrawerSide()).toBe('left');
    expect(getChatPanelDrawerTrigger()).toBe(trigger);
    expect(drawer.isDrawerOpen('left')).toBe(true);

    const focus = vi.spyOn(trigger, 'focus');
    drawer.closeDrawer();
    await flushUi();
    expect(getChatPanelDrawerSide()).toBeNull();
    expect(getChatPanelDrawerTrigger()).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it('captures the activeElement when no trigger is provided', async () => {
    const active = button();
    active.focus();
    const drawer = useChatPanelDrawer();
    drawer.toggleDrawer('right');
    expect(getChatPanelDrawerSide()).toBe('right');
    expect(getChatPanelDrawerTrigger()).toBe(active);

    drawer.toggleDrawer('right');
    await flushUi();
    expect(getChatPanelDrawerSide()).toBeNull();
    expect(document.activeElement).toBe(active);
  });

  it('falls back to the side toggle selector when the saved trigger is disconnected', async () => {
    const leftToggle = button({ 'data-toggle-left-panel': '' });
    const rightToggle = button({ 'data-toggle-right-panel': '' });
    const trigger = button();
    const drawer = useChatPanelDrawer();
    drawer.openDrawer('left', trigger);
    trigger.remove();

    const leftSpy = vi.spyOn(leftToggle, 'focus');
    const rightSpy = vi.spyOn(rightToggle, 'focus');
    drawer.closeDrawer();
    await flushUi();
    expect(document.activeElement).toBe(leftToggle);
    expect(leftSpy).toHaveBeenCalledTimes(1);
    expect(rightSpy).not.toHaveBeenCalled();

    drawer.openDrawer('right', leftToggle);
    leftToggle.remove();
    drawer.closeDrawer();
    await flushUi();
    expect(document.activeElement).toBe(rightToggle);
    expect(rightSpy).toHaveBeenCalledTimes(1);
  });

  it('skips restoration on side switch and respects restoreFocus=false', async () => {
    const leftTrigger = button();
    const rightTrigger = button();
    const drawer = useChatPanelDrawer();
    drawer.openDrawer('left', leftTrigger);
    const leftSpy = vi.spyOn(leftTrigger, 'focus');
    const rightSpy = vi.spyOn(rightTrigger, 'focus');

    drawer.openDrawer('right', rightTrigger);
    await flushUi();
    expect(getChatPanelDrawerSide()).toBe('right');
    expect(getChatPanelDrawerTrigger()).toBe(rightTrigger);
    expect(leftSpy).not.toHaveBeenCalled();
    expect(rightSpy).not.toHaveBeenCalled();

    // A reopen before the scheduled restore cancels the stale close restoration.
    drawer.closeDrawer();
    drawer.openDrawer('left', leftTrigger);
    await flushUi();
    expect(document.activeElement).not.toBe(rightTrigger);
    expect(rightSpy).not.toHaveBeenCalled();

    // Unmount/chat-switch style close clears state without moving focus.
    drawer.closeDrawer({ restoreFocus: false });
    await flushUi();
    expect(getChatPanelDrawerSide()).toBeNull();
    expect(leftSpy).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(leftTrigger);
  });

  it('reset cancels pending restoration and clears trigger state', async () => {
    const trigger = button();
    const drawer = useChatPanelDrawer();
    drawer.openDrawer('left', trigger);
    const focus = vi.spyOn(trigger, 'focus');
    drawer.closeDrawer();
    resetChatPanelDrawer();
    await flushUi();
    expect(getChatPanelDrawerSide()).toBeNull();
    expect(getChatPanelDrawerTrigger()).toBeNull();
    expect(focus).not.toHaveBeenCalled();
  });

  it('re-applies the trigger focus after a delayed vendor close auto-focus', async () => {
    const trigger = button();
    const stale = button();
    const drawer = useChatPanelDrawer();
    drawer.openDrawer('left', trigger);
    const focus = vi.spyOn(trigger, 'focus');
    drawer.closeDrawer();
    await flushUi();
    expect(document.activeElement).toBe(trigger);
    expect(focus).toHaveBeenCalledTimes(1);

    // Simulate the kept-mounted vendor slideover focusing a stale element
    // after its leave transition, then the after:leave hook re-applies focus.
    stale.focus();
    expect(document.activeElement).toBe(stale);
    restoreClosedDrawerFocus('left');
    await flushUi();
    expect(document.activeElement).toBe(trigger);
    expect(focus).toHaveBeenCalledTimes(2);
  });
});
