// Which tags the Tags menus of the library and the new chat offer. It hides a
// tag from the menus only: cards keep it and search finds it. A tag in neither
// list is new, and `hideNew` decides about it.
import { isRecord } from './json';

export interface TagMenu {
  shown: string[];
  hidden: string[];
  hideNew: boolean;
}

export const DEFAULT_TAG_MENU: TagMenu = { shown: [], hidden: [], hideNew: false };

const key = (tag: string): string => tag.trim().toLowerCase();

function keys(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((tag): tag is string => typeof tag === 'string').map(key) : [];
}

export function parseTagMenu(value: unknown): TagMenu {
  if (!isRecord(value)) return { ...DEFAULT_TAG_MENU };
  return { shown: keys(value.shown), hidden: keys(value.hidden), hideNew: value.hideNew === true };
}

/** Nobody has decided about this tag yet. */
export function isNewTag(menu: TagMenu, tag: string): boolean {
  return !menu.shown.includes(key(tag)) && !menu.hidden.includes(key(tag));
}

export function tagOffered(menu: TagMenu, tag: string): boolean {
  if (menu.hidden.includes(key(tag))) return false;
  return !menu.hideNew || menu.shown.includes(key(tag));
}

export function offerTags(menu: TagMenu, tags: readonly string[], offered: boolean): TagMenu {
  const changed = new Set(tags.map(key));
  const without = (list: string[]): string[] => list.filter((tag) => !changed.has(tag));
  return {
    ...menu,
    shown: [...without(menu.shown), ...(offered ? changed : [])],
    hidden: [...without(menu.hidden), ...(offered ? [] : changed)],
  };
}

/** The rule for new tags; those in use now stay as they are. */
export function setHideNew(menu: TagMenu, hideNew: boolean, inUse: readonly string[]): TagMenu {
  const undecided = inUse.filter((tag) => isNewTag(menu, tag));
  return { ...offerTags(menu, undecided, !menu.hideNew), hideNew };
}
