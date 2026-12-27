import type { ProviderInfoDTO } from '@/contracts/wire.generated';
import { priceText } from './model-list-helpers';

// The routing settings of a connection (`provider_config`) as the few choices
// its form offers. What the form cannot show stays as it is in the JSON field.

export type RouterProtocol = 'openrouter' | 'nanogpt';

export function routerProtocol(protocol: string | undefined): RouterProtocol | null {
  return protocol === 'openrouter' || protocol === 'nanogpt' ? protocol : null;
}

/** What happens when the upstream, or every picked one, is down: the reply fails, or another answers. */
export type UpstreamFailure = 'error' | 'other';

export type UpstreamChoice =
  | { kind: 'auto'; sticky: boolean; onFailure: UpstreamFailure }
  /** Tried from the first on. */
  | { kind: 'picked'; ids: string[]; onFailure: UpstreamFailure }
  | { kind: 'custom' };

/** What each router does while nothing is set (server: api.MapRouting). */
export const STICKY_BY_DEFAULT: Record<RouterProtocol, boolean> = { openrouter: true, nanogpt: false };

export function readUpstream(router: RouterProtocol, config: Record<string, unknown>): UpstreamChoice {
  const list = (key: string): unknown[] => (Array.isArray(config[key]) ? (config[key] as unknown[]) : []);
  const [allow, order] = [list('allow'), list('order')];
  const fallbacks = config.allow_fallbacks ?? undefined;
  if (list('fallback').length > 0) return { kind: 'custom' };
  if (allow.length === 0 && order.length === 0) {
    const sticky = typeof config.sticky === 'boolean' ? config.sticky : STICKY_BY_DEFAULT[router];
    // Only NanoGPT asks what a held provider does when it is down.
    if (fallbacks !== undefined && !(router === 'nanogpt' && sticky)) return { kind: 'custom' };
    return { kind: 'auto', sticky, onFailure: fallbacks === true ? 'other' : 'error' };
  }
  if (allow.length === 1 && order.length === 0 && fallbacks === undefined) {
    return { kind: 'picked', ids: [String(allow[0])], onFailure: 'error' };
  }
  if (allow.length === 0) {
    return { kind: 'picked', ids: order.map(String), onFailure: fallbacks === false ? 'error' : 'other' };
  }
  return { kind: 'custom' };
}

export function writeUpstream(router: RouterProtocol, choice: UpstreamChoice): Record<string, unknown> {
  if (choice.kind === 'picked') {
    if (choice.onFailure === 'other') return { order: choice.ids };
    // Several in `allow` have no order of their own.
    return choice.ids.length === 1 ? { allow: choice.ids } : { order: choice.ids, allow_fallbacks: false };
  }
  if (choice.kind === 'custom' || choice.sticky === STICKY_BY_DEFAULT[router]) return {};
  return {
    sticky: choice.sticky,
    ...(choice.sticky && choice.onFailure === 'other' ? { allow_fallbacks: true } : {}),
  };
}

/** Second line of an upstream in the picker: only what the router lists. */
export function upstreamFacts(info: ProviderInfoDTO): string {
  return [
    info.available === false ? 'Listed as unavailable' : '',
    info.context_window ? `Context ${info.context_window.toLocaleString('en-US')}` : '',
    priceText(info),
    info.prompt_cache === false ? 'No prompt cache' : '',
    info.prompt_cache && !info.cached_input_cost_per_million ? 'Prompt cache' : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

export function upstreamLabel(info: ProviderInfoDTO): string {
  const name = info.name || info.id;
  return info.description ? `${name} (${info.description})` : name;
}
