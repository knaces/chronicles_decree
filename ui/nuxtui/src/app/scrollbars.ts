// Scrollbars that stay in view where the browser's own fade away. Firefox on
// Windows 11 lays them over the content, and no style changes that. There
// design/theme.css draws the bar of every scrolling element in its border; this
// finds out whether that is needed and lets the mouse move the bar. The wheel,
// the keyboard and touch scroll as always.

/** Thumb size, the same as in theme.css: a share of the bar, and the least in rem. */
const THUMB_SHARE = 0.2;
const THUMB_LEAST = 2.5;

/** The width of the bars that theme.css draws. */
const OWN_BAR = '0.875rem';

/** The room a scrollbar takes; none where it lies over the content and fades. */
function barRoom(): number {
  const probe = document.createElement('div');
  probe.style.cssText = 'position:absolute;visibility:hidden;width:100px;height:100px;overflow:scroll';
  document.body.append(probe);
  const room = probe.offsetWidth - probe.clientWidth;
  probe.remove();
  return room;
}

/** Which bar of an element a press in its border is on. */
function pressedBar(element: Element, event: PointerEvent): 'x' | 'y' | undefined {
  const name = getComputedStyle(element).animationName;
  const box = element.getBoundingClientRect();
  if (name === 'own-bar-y' && event.clientX >= box.left + element.clientLeft + element.clientWidth) return 'y';
  if (name === 'own-bar-x' && event.clientY >= box.top + element.clientTop + element.clientHeight) return 'x';
  return undefined;
}

function onPointerDown(event: PointerEvent): void {
  const element = event.target;
  if (event.button !== 0 || !(element instanceof HTMLElement)) return;
  const bar = pressedBar(element, event);
  if (!bar) return;
  const vertical = bar === 'y';
  const box = element.getBoundingClientRect();
  const start = vertical ? box.top : box.left;
  const length = vertical ? box.height : box.width;
  const more = vertical ? element.scrollHeight - element.clientHeight : element.scrollWidth - element.clientWidth;
  if (more <= 0) return;
  // A press on the bar selects no text and leaves the focus where it is.
  event.preventDefault();
  event.stopPropagation();

  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const thumb = Math.min(length, Math.max(length * THUMB_SHARE, THUMB_LEAST * rem));
  const room = Math.max(1, length - thumb);
  const at = (move: PointerEvent): number => (vertical ? move.clientY : move.clientX) - start;
  const thumbStart = ((vertical ? element.scrollTop : element.scrollLeft) / more) * room;
  const pressed = at(event);
  const onThumb = pressed >= thumbStart && pressed <= thumbStart + thumb;
  const grip = onThumb ? pressed - thumbStart : thumb / 2;
  const moveTo = (move: PointerEvent): void => {
    const share = Math.min(1, Math.max(0, (at(move) - grip) / room));
    element.scrollTo({ [vertical ? 'top' : 'left']: share * more, behavior: 'instant' });
  };
  if (!onThumb) moveTo(event);

  const done = new AbortController();
  const { signal } = done;
  element.setPointerCapture(event.pointerId);
  element.addEventListener('pointermove', moveTo, { signal });
  for (const end of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    element.addEventListener(end, () => done.abort(), { signal });
  }
}

/** `--scrollbar-room`, for what stands in line with content that scrolls. */
function publishRoom(room: string): void {
  document.documentElement.style.setProperty('--scrollbar-room', room);
}

/** A finger scrolls without a bar, so touch screens keep the browser's own. */
export function installScrollbars(): void {
  if (barRoom() > 0 || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
    const measure = (): void => publishRoom(`${barRoom()}px`);
    measure();
    // Zooming the page changes the width of the browser's bars.
    window.addEventListener('resize', measure);
    return;
  }
  publishRoom(OWN_BAR);
  document.documentElement.dataset.ownScrollbars = '';
  document.addEventListener('pointerdown', onPointerDown, { capture: true });
  // The mouse press that follows would still move the focus and start a selection.
  document.addEventListener(
    'mousedown',
    (event) => {
      if (event.target instanceof Element && pressedBar(event.target, event as PointerEvent)) event.preventDefault();
    },
    { capture: true },
  );
}
