// Bring the place a link leads to into view and mark it for a moment.

const nextFrame = (): Promise<number> => new Promise((done) => requestAnimationFrame(done));

/** Its section opens first: wait until that is done, or the page is too short to scroll. */
export async function sectionOpened(root: HTMLElement): Promise<void> {
  await nextFrame();
  for (let frame = 0; root.closest('[hidden]') && frame < 60; frame += 1) await nextFrame();
  const content = root.closest('[data-form-section]')?.querySelector('[data-slot="content"]');
  await Promise.allSettled((content?.getAnimations?.() ?? []).map((animation) => animation.finished));
}

export function reveal(root: HTMLElement, block: ScrollLogicalPosition = 'start'): void {
  root.scrollIntoView?.({ block });
  root.animate?.(
    [
      { outline: '2px solid var(--ui-primary)', outlineOffset: '2px' },
      { outline: '2px solid var(--ui-primary)', outlineOffset: '2px', offset: 0.7 },
      { outline: '2px solid transparent', outlineOffset: '2px' },
    ],
    { duration: 2000 },
  );
}
