/**
 * Puts the synced `ui.prefs.appearance` and `ui.prefs.customCss` on the page.
 * App.vue calls this in every window whenever they change. The last ones are
 * kept in this browser, so a window opens with them before the synced values
 * arrive.
 */
import { useStorage } from '@vueuse/core';
import { appearanceStyles, parseAppearance } from '@/shared/appearance';
import { ownKey } from '@/shared/ui-id';

export const APPEARANCE_STORAGE_KEY = ownKey('nuxtui-appearance');
const CUSTOM_CSS_ID = 'custom-css';
/** Opens a window without the custom CSS, for one that hides the way back. */
const CUSTOM_CSS_OFF = /[?&]custom-css=off(&|$)/;

const customCssOff = typeof location !== 'undefined' && CUSTOM_CSS_OFF.test(location.search);

/** Without a value the ones used last in this browser are applied. */
export function applyAppearance(next?: { appearance: unknown; customCss: string }): void {
  const stored = useStorage(APPEARANCE_STORAGE_KEY, { appearance: {} as unknown, customCss: '' });
  if (next) stored.value = next;

  const root = document.documentElement;
  const styles = appearanceStyles(parseAppearance(stored.value.appearance));
  for (const [name, value] of Object.entries(styles)) {
    if (value) root.style.setProperty(name, value);
    else root.style.removeProperty(name);
  }

  let sheet = document.getElementById(CUSTOM_CSS_ID);
  if (!sheet) {
    sheet = document.createElement('style');
    sheet.id = CUSTOM_CSS_ID;
  }
  sheet.textContent = customCssOff ? '' : String(stored.value.customCss ?? '');
  // Last in the head, so it wins over the app's own rules.
  document.head.append(sheet);
}
