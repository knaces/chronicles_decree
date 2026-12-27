// The providers offered first in the API editor. A provider is a preset of
// protocol and address, not something that is saved: an API row keeps those
// two, and `providerFor` finds the preset back from them. Every address comes
// from the provider's own documentation (server/docs/provider-presets.md).
import { onPlan } from './connections-core';
import type { ApiDraftValue, ApiProtocol, AuthMode } from './connections-core';

export type ApiProviderGroup = 'hosted' | 'local' | 'other';

export interface ApiProvider {
  id: string;
  label: string;
  group: ApiProviderGroup;
  protocol: ApiProtocol;
  /** Hosted: the one address. */
  baseUrl?: string;
  /** Local: the port the program listens on unless told otherwise. */
  port?: number;
  /** How the key is sent, where that is not `bearer`. */
  authMode?: AuthMode;
  /** The program takes no key. */
  noKey?: boolean;
  /** Paid by a ChatGPT sign-in instead of a key, at one address only. */
  signIn?: boolean;
  /** Its model list is public, so a test says nothing about the key. */
  publicModels?: boolean;
  /** Something to know before choosing it. */
  note?: string;
  /** Other words to find it by. */
  search?: string;
}

const OTHER: ApiProvider = {
  id: 'other',
  label: 'Other (OpenAI-compatible)',
  group: 'other',
  protocol: 'openai',
  search: 'custom proxy',
};

export const API_PROVIDERS: readonly ApiProvider[] = [
  { id: 'openrouter', label: 'OpenRouter', group: 'hosted', protocol: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', publicModels: true },
  // The protocol's paths already carry /api/v1.
  { id: 'nanogpt', label: 'NanoGPT', group: 'hosted', protocol: 'nanogpt', baseUrl: 'https://api.nano-gpt.com', publicModels: true },
  { id: 'deepseek', label: 'DeepSeek', group: 'hosted', protocol: 'openai', baseUrl: 'https://api.deepseek.com' },
  {
    id: 'anthropic',
    label: 'Anthropic',
    group: 'hosted',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    authMode: 'x-api-key',
    search: 'Claude',
    note: 'Claude 4.7 and later take no temperature, top P or top K, so those are not sent to them.',
  },
  { id: 'xai', label: 'xAI', group: 'hosted', protocol: 'openai', baseUrl: 'https://api.grok.com/v1', search: 'Grok' },
  { id: 'openai', label: 'OpenAI', group: 'hosted', protocol: 'openai', baseUrl: 'https://api.openai.com/v1', search: 'GPT' },
  {
    id: 'chatgpt',
    label: 'ChatGPT plan',
    group: 'hosted',
    protocol: 'chatgpt',
    baseUrl: 'https://api.openai.com/v1',
    signIn: true,
    search: 'OpenAI Plus Pro subscription GPT',
    note: "Uses the ChatGPT plan you already pay for, through OpenAI's own sign-in, which is still a preview. Chats count toward your plan's limits. A plan makes no pictures and takes no temperature, top P or response size.",
  },
  // The rest by name.
  { id: 'arliai', label: 'ArliAI', group: 'hosted', protocol: 'openai', baseUrl: 'https://api.arliai.com/v1' },
  { id: 'chutes', label: 'Chutes', group: 'hosted', protocol: 'openai', baseUrl: 'https://llm.chutes.ai/v1', publicModels: true },
  { id: 'cohere', label: 'Cohere', group: 'hosted', protocol: 'openai', baseUrl: 'https://api.cohere.ai/compatibility/v1', search: 'Command' },
  { id: 'deepinfra', label: 'DeepInfra', group: 'hosted', protocol: 'openai', baseUrl: 'https://api.deepinfra.com/v1/openai', publicModels: true },
  { id: 'featherless', label: 'Featherless', group: 'hosted', protocol: 'openai', baseUrl: 'https://api.featherless.ai/v1', publicModels: true },
  { id: 'fireworks', label: 'Fireworks', group: 'hosted', protocol: 'openai', baseUrl: 'https://api.fireworks.ai/inference/v1' },
  { id: 'gemini', label: 'Google Gemini', group: 'hosted', protocol: 'openai', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', search: 'AI Studio' },
  { id: 'groq', label: 'Groq', group: 'hosted', protocol: 'openai', baseUrl: 'https://api.groq.com/openai/v1' },
  { id: 'infermatic', label: 'Infermatic', group: 'hosted', protocol: 'openai', baseUrl: 'https://api.totalgpt.ai/v1', search: 'TotalGPT' },
  {
    id: 'llmgateway',
    label: 'LLM Gateway',
    group: 'hosted',
    protocol: 'openai',
    baseUrl: 'https://api.llmgateway.io/v1',
    publicModels: true,
    note: 'Its terms say that requests are checked automatically and that copies of flagged ones, sexual content included, may be kept for about 90 days.',
  },
  { id: 'mancer', label: 'Mancer', group: 'hosted', protocol: 'openai', baseUrl: 'https://neuro.mancer.tech/oai/v1', publicModels: true },
  { id: 'minimax', label: 'MiniMax', group: 'hosted', protocol: 'openai', baseUrl: 'https://api.minimax.io/v1' },
  { id: 'mistral', label: 'Mistral', group: 'hosted', protocol: 'openai', baseUrl: 'https://api.mistral.ai/v1' },
  { id: 'moonshot', label: 'Moonshot', group: 'hosted', protocol: 'openai', baseUrl: 'https://api.moonshot.ai/v1', search: 'Kimi' },
  { id: 'novita', label: 'Novita', group: 'hosted', protocol: 'openai', baseUrl: 'https://api.novita.ai/openai/v1', publicModels: true },
  { id: 'opencode-go', label: 'OpenCode Go', group: 'hosted', protocol: 'openai', baseUrl: 'https://opencode.ai/inference/go/openai/v1', publicModels: true },
  { id: 'together', label: 'Together', group: 'hosted', protocol: 'openai', baseUrl: 'https://api.together.ai/v1' },
  { id: 'zai', label: 'Z.AI', group: 'hosted', protocol: 'openai', baseUrl: 'https://api.z.ai/api/paas/v4', search: 'GLM Zhipu' },
  { id: 'koboldcpp', label: 'KoboldCpp', group: 'local', protocol: 'koboldcpp', port: 5001 },
  {
    id: 'a1111',
    label: 'Automatic1111, Forge or SD.Next',
    group: 'local',
    protocol: 'a1111',
    port: 7860,
    search: 'stable diffusion webui Forge Neo SDNext pictures images',
    note: 'Makes pictures. Automatic1111 and Forge must be started with --api. A login is saved as a secret written name:password.',
  },
  {
    id: 'comfyui',
    label: 'ComfyUI',
    group: 'local',
    protocol: 'comfyui',
    port: 8188,
    search: 'comfy workflow pictures images',
    note: 'Makes pictures, with a built-in workflow or your own. The ComfyUI desktop app listens on port 8000.',
  },
  {
    id: 'swarmui',
    label: 'SwarmUI',
    group: 'local',
    protocol: 'swarmui',
    port: 7801,
    search: 'swarm stableswarm comfyui pictures images',
    note: 'Makes pictures. With a login turned on there, save a SwarmUI token as the secret.',
  },
  { id: 'llamacpp', label: 'llama.cpp server', group: 'local', protocol: 'openai', port: 9931, note: 'Older versions listen on port 8080.' },
  { id: 'lmstudio', label: 'LM Studio', group: 'local', protocol: 'openai', port: 1234 },
  { id: 'ollama', label: 'Ollama', group: 'local', protocol: 'openai', port: 11434, noKey: true },
  // One entry: both use the same port and address, so a saved row cannot tell them apart.
  {
    id: 'textgen-tabby',
    label: 'TabbyAPI or text-generation-webui',
    group: 'local',
    protocol: 'openai',
    port: 5000,
    search: 'oobabooga TextGen exllama',
    note: 'TabbyAPI asks for a key unless that is turned off in its settings.',
  },
  OTHER,
];

const PROTOCOL_LABELS: Record<ApiProtocol, string> = {
  openai: 'OpenAI',
  openrouter: 'OpenRouter',
  nanogpt: 'NanoGPT',
  anthropic: 'Anthropic',
  chatgpt: 'ChatGPT plan',
  koboldcpp: 'KoboldCPP',
  a1111: 'Automatic1111',
  comfyui: 'ComfyUI',
  swarmui: 'SwarmUI',
};

export function apiProtocolLabel(protocol: string): string {
  return (
    PROTOCOL_LABELS[protocol.toLowerCase() as ApiProtocol] ??
    protocol.charAt(0).toUpperCase() + protocol.slice(1)
  );
}

export function apiProvider(id: string): ApiProvider {
  return API_PROVIDERS.find((provider) => provider.id === id) ?? OTHER;
}

// --- Addresses ---------------------------------------------------------------

/** How the address is given; `client` is the computer the user is using. */
export type ApiAddressType = 'client' | 'fixed' | 'url';

// "my-computer" is the server's name for the user's own machine (providers.md).
const CLIENT_ADDRESS = /^(https?:\/\/my-computer):(\d*)(\/.*)?$/i;

type AddressPart = Pick<ApiDraftValue, 'protocol' | 'endpoint_mode' | 'base_url' | 'fixed_host' | 'fixed_port'>;

const plain = (url: string): string => url.trim().replace(/\/+$/, '').toLowerCase();

export function apiAddressType(draft: AddressPart): ApiAddressType {
  if (draft.endpoint_mode === 'fixed') return 'fixed';
  return CLIENT_ADDRESS.test(draft.base_url.trim()) ? 'client' : 'url';
}

/** The address of a program on the user's computer. */
export function clientAddress(protocol: string, port: number | null | undefined): string {
  return `http://my-computer:${port ?? ''}${protocol === 'openai' || protocol === 'anthropic' ? '/v1' : ''}`;
}

export function clientAddressPort(url: string): number | null {
  const port = CLIENT_ADDRESS.exec(url.trim())?.[2];
  return port ? Number(port) : null;
}

export function withClientAddressPort(url: string, port: number | null): string {
  return url.trim().replace(CLIENT_ADDRESS, (_all, host: string, _port, path = '') => `${host}:${port ?? ''}${path}`);
}

/** How the provider's key is sent unless the user says otherwise. */
export function apiProviderAuth(provider: ApiProvider | null | undefined): AuthMode {
  return provider?.authMode ?? 'bearer';
}

/** What the provider's address is unless the user gives another. */
export function apiProviderAddress(provider: ApiProvider): string {
  if (provider.baseUrl) return provider.baseUrl;
  return provider.port ? clientAddress(provider.protocol, provider.port) : '';
}

export function atProviderAddress(draft: AddressPart, provider: ApiProvider): boolean {
  return draft.endpoint_mode === 'api' && plain(draft.base_url) === plain(apiProviderAddress(provider));
}

/** An address the user gave: neither empty nor a provider's usual one. */
export function hasOwnApiAddress(draft: AddressPart): boolean {
  if (draft.endpoint_mode === 'fixed') return draft.fixed_host.trim().length > 0;
  return draft.base_url.trim().length > 0 && !API_PROVIDERS.some((provider) => atProviderAddress(draft, provider));
}

function isLocalHost(host: string): boolean {
  return (
    !host.includes('.') ||
    host.startsWith('[') ||
    host.endsWith('.local') ||
    /^(127|10|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./.test(host)
  );
}

function localPort(draft: AddressPart): number | null {
  if (draft.endpoint_mode === 'fixed') return draft.fixed_port;
  try {
    const url = new URL(draft.base_url.trim());
    return isLocalHost(url.hostname) && url.port ? Number(url.port) : null;
  } catch {
    return null;
  }
}

/** The provider a saved protocol and address belong to. */
export function providerFor(draft: AddressPart): ApiProvider {
  const protocol = draft.protocol.trim().toLowerCase();
  const same = API_PROVIDERS.filter((provider) => provider.protocol === protocol);
  // A protocol of a single provider names it, wherever it is reached.
  if (protocol !== 'openai') return same[0] ?? OTHER;
  const port = localPort(draft);
  return (
    same.find((provider) => provider.baseUrl && atProviderAddress(draft, provider)) ??
    same.find((provider) => provider.port !== undefined && provider.port === port) ??
    OTHER
  );
}

/** Local programs keep their own API at the root, the OpenAI-compatible one is below /v1. */
const AT_ROOT: readonly string[] = ['koboldcpp', 'a1111', 'comfyui', 'swarmui'];

function withProtocolPath(url: string, from: string, to: string): string {
  if (from === to) return url;
  const text = url.trim();
  if (AT_ROOT.includes(to)) return text.replace(/\/v1\/*$/i, '');
  const bare = AT_ROOT.includes(from) && /^https?:\/\/[^/]+\/?$/i.test(text);
  return bare ? `${text.replace(/\/$/, '')}/v1` : url;
}

/**
 * One request at a time for a program on the user's own computer or network:
 * its single graphics card shares speed and memory between requests, so many at
 * once overload it. The user's decision of 2026-12-27; hosted services start
 * without a limit. A number the user typed stays; the next hosted provider
 * takes the 1 back.
 */
const LOCAL_REQUESTS_AT_ONCE = 1;

function requestsAtOnce(draft: ApiDraftValue, provider: ApiProvider): number | null {
  const own = draft.max_concurrency || null;
  if (provider.group === 'local') return own ?? LOCAL_REQUESTS_AT_ONCE;
  return own === LOCAL_REQUESTS_AT_ONCE && providerFor(draft).group === 'local' ? null : own;
}

/**
 * The draft after choosing a provider. Name, address and port follow only while
 * they are empty or another provider's own; the key stays. A hosted provider
 * always gets its address: the caller keeps the one the user gave at hand. A
 * key and a ChatGPT sign-in do not stand in for each other, so neither stays.
 */
export function applyApiProvider(draft: ApiDraftValue, provider: ApiProvider): ApiDraftValue {
  const name = draft.name.trim();
  const next: ApiDraftValue = {
    ...draft,
    protocol: provider.protocol,
    name:
      provider === OTHER || (name.length > 0 && !API_PROVIDERS.some((each) => each.label === name))
        ? draft.name
        : provider.label,
    max_concurrency: requestsAtOnce(draft, provider),
  };
  if (draft.auth_mode === apiProviderAuth(providerFor(draft))) next.auth_mode = apiProviderAuth(provider);
  if (onPlan(draft.protocol) !== onPlan(provider.protocol)) next.secret_name = '';
  if (provider.signIn) Object.assign(next, { auth_mode: 'bearer', auth_header: '' });
  if (provider.baseUrl) return { ...next, endpoint_mode: 'api', base_url: provider.baseUrl };
  if (provider.port && API_PROVIDERS.some((each) => each.port === draft.fixed_port)) {
    next.fixed_port = provider.port;
  }
  if (hasOwnApiAddress(draft)) {
    return { ...next, base_url: withProtocolPath(draft.base_url, draft.protocol, provider.protocol) };
  }
  if (draft.endpoint_mode === 'fixed') return next;
  const hosted = API_PROVIDERS.some((each) => each.baseUrl && atProviderAddress(draft, each));
  if (provider.port || hosted) return { ...next, base_url: apiProviderAddress(provider) };
  return { ...next, base_url: withProtocolPath(draft.base_url, draft.protocol, provider.protocol) };
}
