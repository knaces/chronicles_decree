// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { installFullText } from '../full-text';

const LONG = 'The Ember Tavern, as told by the lamplighters';

/** A line of text in a box; happy-dom has no layout, so the widths are given. */
function line(text: string, cut: boolean, parent: Element = document.body): HTMLElement {
  const el = document.createElement('span');
  el.style.overflow = 'hidden';
  el.style.textOverflow = 'ellipsis';
  el.textContent = text;
  fit(el, cut);
  parent.append(el);
  return el;
}
function fit(el: Element, cut: boolean): void {
  Object.defineProperty(el, 'clientWidth', { value: 100, configurable: true });
  Object.defineProperty(el, 'scrollWidth', { value: cut ? 300 : 100, configurable: true });
}
const point = (el: Element) => el.dispatchEvent(new Event('pointerover', { bubbles: true }));

describe('full text of cut lines', () => {
  beforeAll(installFullText);
  afterEach(() => document.body.replaceChildren());

  it('shows it only while the text is cut', () => {
    const el = line(LONG, true);
    point(el);
    expect(el.title).toBe(LONG);
    fit(el, false);
    point(el);
    expect(el.hasAttribute('title')).toBe(false);
  });

  it('follows the text and keeps the title the component set', () => {
    const el = line(LONG, true);
    el.title = 'Open it';
    point(el);
    expect(el.title).toBe(`${LONG}\nOpen it`);
    el.textContent = 'Another long name';
    point(el);
    expect(el.title).toBe('Another long name\nOpen it');
  });

  it('leaves text alone that fits, is said already or has a tooltip', () => {
    const fits = line(LONG, false);
    point(fits);
    expect(fits.hasAttribute('title')).toBe(false);

    const said = document.createElement('p');
    said.title = `${LONG} and more`;
    document.body.append(said);
    const inner = line(LONG, true, said);
    point(inner);
    expect(inner.hasAttribute('title')).toBe(false);

    const tip = document.createElement('button');
    tip.dataset.graceAreaTrigger = '';
    document.body.append(tip);
    const label = line(LONG, true, tip);
    point(label);
    expect(label.hasAttribute('title')).toBe(false);
  });
});
