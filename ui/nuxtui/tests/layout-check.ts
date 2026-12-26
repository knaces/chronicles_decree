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
        if (animation.effect?.getComputedTiming().iterations !== Infinity) animation.finish();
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
