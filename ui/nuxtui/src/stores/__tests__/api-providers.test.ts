import { describe, expect, it } from 'vitest';
import {
  API_PROVIDERS,
  apiAddressType,
  apiProvider,
  apiProviderAddress,
  applyApiProvider,
  clientAddressPort,
  providerFor,
  withClientAddressPort,
} from '../api-providers';
import { API_PROTOCOLS, emptyApiDraft, validateApiDraft } from '../connections-core';

const choose = (id: string, over = {}) => applyApiProvider({ ...emptyApiDraft(), ...over }, apiProvider(id));

describe('API providers', () => {
  it('gives every provider a known protocol, a valid address and a way back from a saved row', () => {
    for (const provider of API_PROVIDERS) {
      expect(API_PROTOCOLS).toContain(provider.protocol);
      if (provider.group === 'other') continue;
      const draft = choose(provider.id);
      expect(validateApiDraft(draft), provider.id).toEqual([]);
      expect(providerFor(draft).id).toBe(provider.id);
    }
    expect(choose('openrouter').base_url).toBe('https://openrouter.ai/api/v1');
    expect(choose('nanogpt').base_url).toBe('https://api.nano-gpt.com');
    expect(choose('koboldcpp').base_url).toBe('http://my-computer:5001');
    expect(choose('ollama').base_url).toBe('http://my-computer:11434/v1');
  });

  it('finds the provider of a row from its protocol and address', () => {
    const row = (over: object) => providerFor({ ...emptyApiDraft(), ...over }).id;
    expect(row({ protocol: 'openrouter', base_url: 'https://proxy.example/v1' })).toBe('openrouter');
    expect(row({ base_url: 'https://API.deepseek.com/' })).toBe('deepseek');
    expect(row({ base_url: 'http://192.168.1.4:1234/v1' })).toBe('lmstudio');
    expect(row({ endpoint_mode: 'fixed', fixed_host: 'box', fixed_port: 11434 })).toBe('ollama');
    expect(row({ base_url: 'https://example.com:11434/v1' })).toBe('other');
    expect(row({ base_url: 'https://my-own.example/v1' })).toBe('other');
  });

  it('keeps what the user typed when the provider changes', () => {
    const typed = { name: 'Mine', base_url: 'http://192.168.1.4:9999/v1', secret_name: 'Key' };
    expect(choose('ollama', typed)).toMatchObject(typed);
    expect(choose('other', typed)).toMatchObject(typed);
    // KoboldCpp's own API is not below /v1.
    expect(choose('koboldcpp', typed).base_url).toBe('http://192.168.1.4:9999');
    expect(choose('other', { protocol: 'koboldcpp', base_url: 'http://10.0.0.2:7' }).base_url).toBe('http://10.0.0.2:7/v1');
    const fixed = { endpoint_mode: 'fixed', fixed_host: 'box', fixed_port: 5001 };
    expect(choose('lmstudio', fixed)).toMatchObject({ ...fixed, fixed_port: 1234 });
    expect(choose('lmstudio', { ...fixed, fixed_port: 7000 })).toMatchObject({ ...fixed, fixed_port: 7000 });
  });

  it('replaces the values of the provider before', () => {
    const next = applyApiProvider(choose('deepseek', { secret_name: 'Key' }), apiProvider('mistral'));
    expect(next).toMatchObject({ name: 'Mistral', base_url: 'https://api.mistral.ai/v1', secret_name: 'Key' });
    expect(applyApiProvider(next, apiProvider('other'))).toMatchObject({ name: 'Mistral', base_url: '' });
  });

  it('never lets a key and a ChatGPT sign-in stand in for each other', () => {
    const plan = choose('chatgpt', { secret_name: 'Key', auth_mode: 'header', auth_header: 'X' });
    expect(plan).toMatchObject({ protocol: 'chatgpt', secret_name: '', auth_mode: 'bearer', auth_header: '' });
    const signedIn = { ...plan, secret_name: 'chatgpt:one' };
    expect(applyApiProvider(signedIn, apiProvider('openai'))).toMatchObject({ protocol: 'openai', secret_name: '' });
    expect(providerFor(choose('openai')).id).toBe('openai');
  });

  it('sends the key the way the provider takes it', () => {
    const anthropic = choose('anthropic', { secret_name: 'Key' });
    expect(anthropic).toMatchObject({ protocol: 'anthropic', auth_mode: 'x-api-key', secret_name: 'Key' });
    expect(applyApiProvider(anthropic, apiProvider('openai')).auth_mode).toBe('bearer');
    expect(choose('anthropic', { auth_mode: 'header', auth_header: 'X' }).auth_mode).toBe('header');
  });

  it('starts every local program with one request at once, and takes that back', () => {
    for (const local of API_PROVIDERS.filter((each) => each.group === 'local')) {
      expect(choose(local.id).max_concurrency, local.id).toBe(1);
    }
    const comfy = choose('comfyui');
    expect(applyApiProvider(comfy, apiProvider('ollama')).max_concurrency).toBe(1);
    expect(applyApiProvider(comfy, apiProvider('nanogpt')).max_concurrency).toBeNull();
    expect(choose('openrouter').max_concurrency).toBeNull();
    expect(choose('comfyui', { max_concurrency: 3 }).max_concurrency).toBe(3);
  });

  it('reads and sets the port of an address on the user computer', () => {
    const url = apiProviderAddress(apiProvider('lmstudio'));
    expect(clientAddressPort(url)).toBe(1234);
    expect(withClientAddressPort(url, 4321)).toBe('http://my-computer:4321/v1');
    const cleared = { ...choose('lmstudio'), base_url: withClientAddressPort(url, null) };
    expect(apiAddressType(cleared)).toBe('client');
    expect(validateApiDraft(cleared).map((issue) => issue.message)).toEqual(['Port is required.']);
    expect(validateApiDraft({ ...cleared, base_url: withClientAddressPort(url, 70000) })).toHaveLength(1);
  });
});
