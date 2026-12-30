// What a link in the guide leads to. Links are ordinary Markdown links, so the
// files stay readable elsewhere; `app:` ones name a place in the app.
import { GLOSSARY } from './content';

export const GUIDE_ACTIONS = ['new-chat', 'guided-start', 'shortcuts'] as const;
export type GuideAction = (typeof GUIDE_ACTIONS)[number];

export type GuideJump =
  /** `app:/settings/scroll?section=Context%20split`, or `?field=<config path>` */
  | { kind: 'page'; path: string }
  /** `app:panel/chat.party`, a side panel of a chat; `?section=` too */
  | { kind: 'panel'; surface: string; section?: string }
  /** `app:chat/settings?tab=history`, a page over a chat */
  | { kind: 'chat'; page: string }
  /** `app:do/new-chat` */
  | { kind: 'do'; action: GuideAction };

export type GuideLinkTarget =
  | { kind: 'term'; id: string }
  | { kind: 'topic'; topic: string; part?: string }
  | { kind: 'jump'; jump: GuideJump }
  | { kind: 'web'; href: string };

function parseJump(address: string): GuideJump | null {
  if (address.startsWith('/')) return { kind: 'page', path: address };
  const [, where, rest = '', query = ''] = /^(\w+)\/([^?]+)(?:\?(.*))?$/.exec(address) ?? [];
  if (where === 'panel') {
    const section = new URLSearchParams(query).get('section');
    return { kind: 'panel', surface: rest, ...(section && { section }) };
  }
  if (where === 'chat') return { kind: 'chat', page: query ? `${rest}?${query}` : rest };
  if (where === 'do') {
    const action = GUIDE_ACTIONS.find((name) => name === rest);
    return action ? { kind: 'do', action } : null;
  }
  return null;
}

export function parseGuideLink(href: string): GuideLinkTarget | null {
  if (/^https?:/.test(href)) return { kind: 'web', href };
  if (href.startsWith('app:')) {
    const jump = parseJump(href.slice(4));
    return jump && { kind: 'jump', jump };
  }
  const [, topic, part] = /^([\w-]+)\.md(?:#(.+))?$/.exec(href) ?? [];
  if (!topic) return null;
  if (topic === GLOSSARY && part) return { kind: 'term', id: part };
  return { kind: 'topic', topic, ...(part && { part }) };
}
