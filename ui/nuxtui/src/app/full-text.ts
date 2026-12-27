// Text that ends in "..." shows in full when the pointer rests on it. One
// listener does it for the whole window, so no component has to know whether
// its text fits. A title the component set itself stays below the full text.

/** Elements whose title was set here, and what it was before. */
const own = new WeakMap<Element, { before: string | null; full: string }>();

const plain = (text: string | null): string => (text ?? '').replace(/\s+/g, ' ').trim();

function isCut(el: Element): boolean {
  const style = getComputedStyle(el);
  if (style.webkitLineClamp && style.webkitLineClamp !== 'none') return el.scrollHeight > el.clientHeight + 1;
  return style.textOverflow === 'ellipsis' && style.overflowX !== 'visible' && el.scrollWidth > el.clientWidth;
}

function showFull(el: Element): void {
  const mine = own.get(el);
  // The component wrote a new title since: that one counts.
  if (mine && el.getAttribute('title')?.startsWith(mine.full)) {
    if (mine.before === null) el.removeAttribute('title');
    else el.setAttribute('title', mine.before);
  }
  own.delete(el);
  if (!isCut(el)) return;
  const full = plain(el.textContent);
  const before = el.getAttribute('title');
  const near = plain(el.closest('[title]')?.getAttribute('title') ?? null);
  if (!full || near.includes(full)) return;
  own.set(el, { before, full });
  el.setAttribute('title', near ? `${full}\n${near}` : full);
}

function onPointerOver(event: Event): void {
  const start = event.target instanceof Element ? event.target : null;
  // A tooltip already says it; two at once would cover each other.
  if (!start || start.closest('[data-grace-area-trigger]')) return;
  for (let at: Element | null = start; at && at !== document.body; at = at.parentElement) showFull(at);
}

export function installFullText(): void {
  document.addEventListener('pointerover', onPointerOver, { capture: true, passive: true });
}
