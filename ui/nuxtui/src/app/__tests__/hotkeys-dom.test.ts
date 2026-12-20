// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { isTopmostDialog, modalDialogOpen, topmostDialog } from '../hotkeys';

afterEach(() => {
  document.body.innerHTML = '';
});

function makeDialog(state: string | null = 'open'): HTMLElement {
  const el = document.createElement('div');
  el.setAttribute('role', 'dialog');
  if (state !== null) el.setAttribute('data-state', state);
  document.body.appendChild(el);
  return el;
}

describe('dialog predicates', () => {
  it('tracks the last visible open dialog in document order', () => {
    const first = makeDialog();
    const hidden = makeDialog();
    hidden.style.display = 'none';
    const closed = makeDialog('closed');
    const second = makeDialog();

    expect(modalDialogOpen()).toBe(true);
    expect(topmostDialog()).toBe(second);
    expect(isTopmostDialog(second)).toBe(true);
    expect(isTopmostDialog(first)).toBe(false);

    const inner = document.createElement('span');
    second.appendChild(inner);
    expect(isTopmostDialog(inner)).toBe(true);
    expect(isTopmostDialog(null)).toBe(false);

    second.remove();
    hidden.remove();
    closed.remove();
    expect(topmostDialog()).toBe(first);
    expect(isTopmostDialog(first)).toBe(true);
    expect(isTopmostDialog(inner)).toBe(false);
  });

  it('exempts panel drawers only when requested', () => {
    const drawer = makeDialog();
    drawer.setAttribute('data-panel-drawer', '');
    const modal = makeDialog();

    expect(topmostDialog()).toBe(modal);
    expect(topmostDialog({ exceptPanelDrawer: true })).toBe(modal);

    modal.remove();
    expect(topmostDialog()).toBe(drawer);
    expect(isTopmostDialog(drawer)).toBe(true);
    expect(topmostDialog({ exceptPanelDrawer: true })).toBeNull();
    expect(isTopmostDialog(drawer, { exceptPanelDrawer: true })).toBe(false);
    expect(modalDialogOpen({ exceptPanelDrawer: true })).toBe(false);
  });

  it('returns null/false when no visible dialog exists', () => {
    expect(modalDialogOpen()).toBe(false);
    expect(topmostDialog()).toBeNull();
    expect(isTopmostDialog(document.createElement('div'))).toBe(false);
    const hidden = makeDialog();
    hidden.style.visibility = 'hidden';
    expect(topmostDialog()).toBeNull();
  });
});
