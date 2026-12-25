// Open a dropdown menu and choose from it the way a pointer does.
import { flushPromises } from '@vue/test-utils';
import type { DOMWrapper } from '@vue/test-utils';

const items = (): HTMLElement[] => [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')];

export async function openMenu(trigger: DOMWrapper<Element>): Promise<string[]> {
  await trigger.trigger('click');
  await flushPromises();
  return items().map((item) => item.textContent?.trim() ?? '');
}

export async function chooseItem(label: string): Promise<void> {
  const item = items().find((element) => element.textContent?.trim() === label);
  if (!item) throw new Error(`No menu item "${label}" among: ${items().map((element) => element.textContent?.trim()).join(', ')}`);
  item.click();
  await flushPromises();
}
