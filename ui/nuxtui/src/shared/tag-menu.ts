// Which tags the Tags menus of the library and the new chat offer. It hides a
// tag from the menus only: cards keep it and search finds it. A tag in neither
// list is new, and `hideNew` decides about it. A group shows several tags under
// one name; that name stands for them wherever tags are picked.
import { isRecord } from './json';

/** `tags` in lower case. A tag called like the group belongs to it too. */
export interface TagGroup {
  name: string;
  tags: string[];
}

export interface TagMenu {
  shown: string[];
  hidden: string[];
  hideNew: boolean;
  groups: TagGroup[];
}

export const DEFAULT_TAG_MENU: TagMenu = { shown: [], hidden: [], hideNew: false, groups: [] };

export const tagKey = (tag: string): string => tag.trim().toLowerCase();

function keys(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((tag): tag is string => typeof tag === 'string').map(tagKey) : [];
}

function parseGroups(value: unknown): TagGroup[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((group) =>
    isRecord(group) && typeof group.name === 'string' && group.name.trim() !== ''
      ? [{ name: group.name.trim(), tags: keys(group.tags) }]
      : [],
  );
}

export function parseTagMenu(value: unknown): TagMenu {
  if (!isRecord(value)) return { ...DEFAULT_TAG_MENU };
  return { shown: keys(value.shown), hidden: keys(value.hidden), hideNew: value.hideNew === true, groups: parseGroups(value.groups) };
}

/** Nobody has decided about this tag yet. */
export function isNewTag(menu: TagMenu, tag: string): boolean {
  return !menu.shown.includes(tagKey(tag)) && !menu.hidden.includes(tagKey(tag));
}

export function tagOffered(menu: TagMenu, tag: string): boolean {
  if (menu.hidden.includes(tagKey(tag))) return false;
  return !menu.hideNew || menu.shown.includes(tagKey(tag));
}

export function offerTags(menu: TagMenu, tags: readonly string[], offered: boolean): TagMenu {
  const changed = new Set(tags.map(tagKey));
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

export function groupOfTag(menu: TagMenu, tag: string): TagGroup | undefined {
  const wanted = tagKey(tag);
  return menu.groups.find((group) => tagKey(group.name) === wanted || group.tags.includes(wanted));
}

/** What the menus call this tag: the name of its group, or itself. */
export function menuTag(menu: TagMenu, tag: string): string {
  return groupOfTag(menu, tag)?.name ?? tag;
}

/** Add a group, or change the one called `previous`; a new one is offered at once. */
export function setTagGroup(menu: TagMenu, previous: string | null, group: TagGroup): TagMenu {
  const offered = previous === null || tagOffered(menu, previous);
  const groups = [
    ...menu.groups.filter((other) => other.name !== previous),
    { name: group.name.trim(), tags: [...new Set(group.tags.map(tagKey))] },
  ];
  return offerTags({ ...menu, groups }, [group.name], offered);
}

export function ungroupTags(menu: TagMenu, name: string): TagMenu {
  return { ...menu, groups: menu.groups.filter((group) => group.name !== name) };
}
