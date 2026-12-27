/** The word that stands for the pictures made in the chat itself, as a name does
 * for a character's. */
export const CHAT_PICTURES = 'chat';

/** How a stored value names a gallery picture: its id, after the name of the
 * character it belongs to (server `internal/pictures`). */
export function pictureRef(owner: string, shortId: string): string {
  const name = owner.replace(/,/g, ' ').split(/\s+/).filter(Boolean).join(' ');
  return name ? `${name}, ${shortId}` : shortId;
}
