/**
 * Which installed interface this is. Every interface is served from a folder of
 * its own (`/<folder>/`), and all of them share one browser origin, so the folder
 * name is part of everything this one keeps: the browser database, the sync
 * worker, stored values and the saved settings on the server. A changed copy
 * under another name thus never reads or writes what belongs to the original.
 */

/** Also the name while developing, where the app is served at `/`. */
const ORIGINAL_ID = 'nuxtui';

export function uiIdOf(base: string | undefined): string {
  return (base ?? '').replace(/^\/|\/$/g, '') || ORIGINAL_ID;
}

export const UI_ID = uiIdOf(import.meta.env?.BASE_URL);

/** Name for a value in the browser's storage; the original keeps the plain name. */
export function ownKey(name: string, id: string = UI_ID): string {
  return id === ORIGINAL_ID ? name : `${id}:${name}`;
}
