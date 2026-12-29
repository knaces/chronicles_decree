// What the layout check looks for, run inside the page. Each function is sent
// to the browser on its own, so it uses nothing from around it.

export interface LayoutProblem {
  /** What is wrong, in the words of the report. */
  kind: string;
  /** The nearest named elements, outermost first; what an exception matches. */
  where: string;
  text: string;
  /** How far it goes past its box, in px. */
  by: number;
}

/** Wait until the page shows its content, stopped moving and stayed the same for `quiet` ms. */
export async function settle(quiet: number): Promise<void> {
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const busy = () =>
    [...document.querySelectorAll('[aria-busy="true"]')].some((el) => el.checkVisibility()) ||
    document.getAnimations().some(
      (animation) =>
        // A scrollbar's animation follows the scroll position, not the clock.
        animation.timeline === document.timeline &&
        animation.playState === 'running' &&
        animation.effect?.getComputedTiming().iterations !== Infinity,
    );
  const until = performance.now() + 5000;
  let size = -1;
  let since = performance.now();
  await frame();
  while (performance.now() < until) {
    await frame();
    const now = document.getElementsByTagName('*').length;
    if (now !== size || busy()) {
      size = now;
      since = performance.now();
    } else if (performance.now() - since >= quiet) return;
  }
}

/**
 * Sections in every state: all closed, each one open alone, all open. A closed
 * one is as high as its header, an open one as its content, and in a side panel
 * all are as wide as the panel. Leaves every section open.
 */
export async function checkSections(): Promise<LayoutProblem[]> {
  const problems = new Map<string, LayoutProblem>();
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const shown = () =>
    [...document.querySelectorAll<HTMLElement>('[data-form-section]')].filter((el) => el.checkVisibility());
  const toggle = (section: HTMLElement) =>
    section.querySelector<HTMLElement>('[data-section-toggle]')?.click();
  const set = async (open: (section: HTMLElement) => boolean) => {
    // Opening one can show more inside it.
    for (let round = 0; round < 4; round += 1) {
      const wrong = shown().filter((el) => (el.dataset.open === 'true') !== open(el));
      if (wrong.length === 0) return;
      wrong.forEach(toggle);
      await frame();
      await frame();
      document.getAnimations().forEach((animation) => {
        if (animation.timeline === document.timeline && animation.effect?.getComputedTiming().iterations !== Infinity) animation.finish();
      });
      await frame();
    }
  };
  const look = (state: string) => {
    for (const section of shown()) {
      const name = section.dataset.formSection ?? '';
      const add = (kind: string, by: number) => {
        if (by > 1) problems.set(`${kind} ${name}`, { kind, where: `section "${name}"`, text: state, by: Math.round(by) });
      };
      const box = section.getBoundingClientRect();
      const header = section.querySelector('[data-section-toggle]')!.closest('[data-slot="header"]') ?? section.firstElementChild!;
      if (section.dataset.open !== 'true') add('closed section is stretched', box.height - header.getBoundingClientRect().height - 2);
      add('section is cut off', section.scrollHeight - section.clientHeight);
      if (section.closest('[data-panel-side]')) {
        const parent = section.parentElement!;
        const style = getComputedStyle(parent);
        add(
          'section is narrower than its panel',
          parent.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - box.width,
        );
      }
    }
  };
  if (shown().length === 0) return [];
  await set(() => false);
  look('all closed');
  // Nested ones show only inside an open one.
  const top = shown();
  for (const section of top) {
    const path = (el: HTMLElement) => el === section || section.contains(el);
    await set((el) => path(el) || el.contains(section));
    look(`only "${section.dataset.formSection}" open`);
  }
  await set(() => true);
  look('all open');
  return [...problems.values()];
}

/**
 * Text and controls that go past a box they cannot be scrolled in, and text cut
 * with "..." whose full text is nowhere to be had. Text under a tooltip is
 * marked `data-layout-hover="<n>"`: only hovering tells what the tooltip says.
 * Also what scrolls without a bar: this browser lays its own over the content,
 * so design/theme.css has to draw one, as in Firefox. And buttons that leave the
 * mouse an arrow.
 */
export function checkCutOff(): LayoutProblem[] {
  const problems = new Map<string, LayoutProblem>();
  const plain = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();
  const name = (el: Element): string => {
    const data = el.getAttributeNames().find((attr) => attr.startsWith('data-') && !/^data-(v-|slot|state|orientation|reka|open|side|align|active|grace|disabled|layout|collection|highlighted|index|size|part)/.test(attr));
    return data ? `[${data}${/-(id|key)$/.test(data) || el.getAttribute(data) === '' ? '' : `=${el.getAttribute(data)!.slice(0, 30)}`}]` : '';
  };
  const where = (el: Element): string => {
    const names: string[] = [];
    for (let at: Element | null = el; at && names.length < 3; at = at.parentElement) {
      const own = name(at);
      if (own) names.unshift(own);
    }
    return `${names.join(' ')} ${el.tagName.toLowerCase()}`.trim();
  };
  const add = (kind: string, el: Element, text: string, by: number) => {
    const problem = { kind, where: where(el), text: plain(text).slice(0, 90), by: Math.round(by) };
    const key = `${kind} ${problem.where}`;
    if (!problems.has(key)) problems.set(key, problem);
  };
  const readable = (el: Element, full: string): boolean => {
    // As when a pointer rests on it: app/full-text gives cut text its title.
    el.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
    for (let at: Element | null = el; at; at = at.parentElement) {
      const title = plain(at.getAttribute('title'));
      if (title && title.includes(full)) return true;
    }
    return false;
  };
  let hovers = 0;

  const inspect = (start: Element, rect: DOMRect, text: string, fontSize: number) => {
    const box = { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
    let absolute = false;
    let boxed = false;
    for (let at: Element | null = start; at && at !== document.documentElement; at = at.parentElement) {
      const style = getComputedStyle(at);
      if (absolute && style.position === 'static') continue;
      absolute = false;
      if (style.display !== 'inline' && style.display !== 'contents') {
        const outer = at.getBoundingClientRect();
        // Hidden for the eye only: a screen reader reads it.
        if (outer.width <= 1 && outer.height <= 1 && style.overflow === 'hidden') return;
        const left = outer.left + at.clientLeft;
        const top = outer.top + at.clientTop;
        const inner = { left, right: left + at.clientWidth, top, bottom: top + at.clientHeight };
        const past = {
          x: Math.max(inner.left - box.left, box.right - inner.right),
          // Glyph boxes are higher than tight lines; a part of a letter counts.
          y: Math.max(inner.top - box.top, box.bottom - inner.bottom) - fontSize * 0.3,
        };
        const hides = { x: style.overflowX, y: style.overflowY };
        for (const axis of ['x', 'y'] as const) {
          if (past[axis] <= 1) continue;
          if (hides[axis] === 'auto' || hides[axis] === 'scroll') {
            // Reachable; what matters further out is only the part that shows.
            const [from, to] = axis === 'x' ? (['left', 'right'] as const) : (['top', 'bottom'] as const);
            box[from] = Math.max(box[from], inner[from]);
            box[to] = Math.min(box[to], inner[to]);
            if (box[from] >= box[to]) return;
          } else if (hides[axis] === 'hidden' || hides[axis] === 'clip') {
            const dots = (axis === 'x' && style.textOverflow === 'ellipsis') || style.webkitLineClamp !== 'none';
            if (!dots) add('cut off', start, text, past[axis]);
            else {
              const full = plain(at.textContent);
              if (readable(at, full)) return;
              const tip = at.closest<HTMLElement>('[data-grace-area-trigger]');
              if (tip) {
                hovers += 1;
                tip.dataset.layoutHover = JSON.stringify({ n: hovers, full, where: where(at) });
              } else add('"..." without a way to read the rest', at, full, past[axis]);
            }
            return;
          } else if (axis === 'x' && !boxed && start !== at && !style.position.includes('sticky')) {
            const edge = parseFloat(style.borderRightWidth) > 0 || !/, 0\)$|transparent/.test(style.backgroundColor);
            if (edge) {
              add('sticks out of its box', start, text, past.x);
              return;
            }
          }
        }
        if (parseFloat(style.borderRightWidth) > 0) boxed = true;
      }
      if (style.position === 'fixed') break;
      absolute = style.position === 'absolute';
    }
    const page = Math.max(-box.left, box.right - window.innerWidth);
    if (page > 1) add('goes past the window', start, text, page);
  };

  // theme.css gives the hand to what is a button for the browser or a screen reader.
  for (const el of document.querySelectorAll('button, a[href], summary, select, [role="button"], [role="tab"], [role="switch"], [role="option"], [role^="menuitem"]')) {
    if (!el.checkVisibility() || el.matches(':disabled, [aria-disabled="true"], [data-disabled]')) continue;
    if (/^(auto|default)$/.test(getComputedStyle(el).cursor)) add('clickable without the hand', el, el.textContent ?? '', 0);
  }

  document.querySelectorAll('[data-layout-hover]').forEach((el) => el.removeAttribute('data-layout-hover'));
  // Hidden for the eye only: a screen reader reads it.
  const forReaders = [...document.querySelectorAll<HTMLElement>('[class*="sr-only"]')].filter((el) => el.offsetWidth <= 1);
  const visible = (el: Element) =>
    el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && !forReaders.some((hidden) => hidden.contains(el));
  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const node = texts.currentNode;
    const parent = node.parentElement;
    if (!parent || !plain(node.textContent) || !visible(parent)) continue;
    if (parent.closest('script, style, noscript, option, svg, textarea')) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    inspect(parent, rect, node.textContent ?? '', parseFloat(getComputedStyle(parent).fontSize));
  }
  for (const el of document.querySelectorAll<HTMLElement>('button, input, textarea, select, [role="switch"]')) {
    if (!visible(el) || !el.parentElement) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 1 || rect.height <= 1) continue;
    inspect(el.parentElement, rect, `control "${plain(el.getAttribute('aria-label') ?? el.textContent)}"`, 0);
  }
  for (const el of document.querySelectorAll('*')) {
    const style = getComputedStyle(el);
    const more = {
      y: /auto|scroll/.test(style.overflowY) ? el.scrollHeight - el.clientHeight : 0,
      x: /auto|scroll/.test(style.overflowX) ? el.scrollWidth - el.clientWidth : 0,
    };
    const by = Math.max(more.x, more.y);
    // The tab strip of a side panel hides its bar: its menu lists every tab.
    if (by <= 1 || !visible(el) || String(el.className).includes('[scrollbar-width:none]')) continue;
    if (!style.animationName.startsWith('own-bar')) add('scrolls without a scrollbar', el, '', by);
  }
  const canvas = document.createElement('canvas').getContext('2d')!;
  for (const input of document.querySelectorAll('input')) {
    if (!visible(input) || !input.placeholder || input.value) continue;
    const style = getComputedStyle(input);
    canvas.font = style.font;
    const room = input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const past = canvas.measureText(input.placeholder).width - room;
    if (past > 1 && !readable(input, plain(input.placeholder))) add('placeholder is cut', input, input.placeholder, past);
  }
  return [...problems.values()];
}
