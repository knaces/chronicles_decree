import type { ServerSetup } from '@/contracts/wire.generated';
import { setByPath } from '@/stores/helpers';

// What the first setup asks about the server, and the system settings the
// answers stand for. Pure, so tests run in Node.

/** The user's words for the two switches; the setup and the Server page share them. */
export const COMPRESSION_LABEL = 'Compression system';
export const COMPRESSION_TEXT =
  'Recommended. Recent messages stay verbatim and older turns are compressed step by step, so more of the story fits in your context window. Turn it off to send all turns verbatim, the traditional way.';
export const MEANING_LABEL = 'Find lore by meaning';
export const MEANING_TEXT =
  'Matches lore by what the chat is about, not only by its words. This takes more processor time, so turn it off on a weaker server with several active users.';

/** What a network without a password means; shown wherever the app is opened to one. */
export const OPEN_NETWORK_TITLE = 'Everyone in your network can open the app';
export const OPEN_NETWORK_TEXT =
  'No password is set, so every device there gets in without signing in. It can read and change everything, and use your connections and API keys. Set a password to prevent that.';

export type ServerUse = 'alone' | 'several';
export type Reach = 'local' | 'network';

export interface ServerAnswers {
  reach: Reach;
  meaning: boolean;
  compression: boolean;
  companion: boolean;
}

/** Host and port of a listen address; the host of `[::1]:80` has no brackets. */
function splitListen(listen: string): { host: string; port: string } {
  const colon = listen.lastIndexOf(':');
  return { host: listen.slice(0, colon).replace(/^\[|\]$/g, ''), port: listen.slice(colon + 1) };
}

export function reachOf(listen: string): Reach {
  const { host } = splitListen(listen);
  return host === 'localhost' || host === '::1' || host.startsWith('127.') ? 'local' : 'network';
}

/** The listen address for an answer; one that already fits stays as it is. */
export function listenFor(reach: Reach, listen: string): string {
  if (reachOf(listen) === reach) return listen;
  return `${reach === 'local' ? '127.0.0.1' : '0.0.0.0'}:${splitListen(listen).port}`;
}

/** What other devices type; empty when this computer has no address on a home network. */
export function networkUrl(setup: ServerSetup): string {
  const { host, port } = splitListen(setup.listen);
  const every = host === '' || host === '0.0.0.0' || host === '::';
  const address = every || reachOf(setup.listen) === 'local' ? setup.network_address : host;
  if (!address) return '';
  return `http://${address.includes(':') ? `[${address}]` : address}${port === '80' ? '' : `:${port}`}`;
}

/** The answers that say what the server does now. */
export function answersNow(setup: ServerSetup): ServerAnswers {
  return {
    reach: reachOf(setup.listen),
    meaning: setup.meaning_allowed,
    compression: setup.server_compression,
    companion: setup.companion_used,
  };
}

/**
 * What fits the use. Compression is recommended for both; matching lore by
 * meaning costs processor time for every message of everyone.
 */
export function suggested(use: ServerUse, setup: ServerSetup): ServerAnswers {
  const alone = use === 'alone';
  const fixed = setup.listen_fixed === 'address' || setup.remote;
  return {
    reach: fixed ? reachOf(setup.listen) : alone ? 'local' : 'network',
    meaning: alone,
    compression: true,
    companion: true,
  };
}

/** The settings that differ from now, as a system config patch. */
export function settingsPatch(answers: ServerAnswers, setup: ServerSetup): Record<string, unknown> {
  let patch: Record<string, unknown> = {};
  const set = (path: string, value: unknown) => {
    patch = setByPath(patch, path, value);
  };
  const listen = listenFor(answers.reach, setup.listen);
  if (setup.listen_fixed !== 'address' && listen !== setup.listen) set('server.listen', listen);
  if (answers.meaning !== setup.meaning_allowed) set('vectors.allowed', answers.meaning);
  if (answers.companion !== setup.companion_used) set('companion.enabled', answers.companion);
  if (answers.compression !== setup.server_compression) set('compression.server.enabled', answers.compression);
  return patch;
}
