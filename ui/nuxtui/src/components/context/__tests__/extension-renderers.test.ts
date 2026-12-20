import { afterEach, describe, expect, it } from 'vitest';
import { defineComponent } from 'vue';
import {
  clearExtensionRenderers,
  extensionRendererKeys,
  getExtensionRenderer,
  hasExtensionRenderer,
  registerExtensionRenderer,
  registeredExtensionRendererKeys,
  unregisterExtensionRenderer,
} from '../extension-renderers';

const StubExt = defineComponent({ name: 'StubExt', template: '<div />' });
const StubNamespace = defineComponent({ name: 'StubNamespace', template: '<div />' });
const StubOther = defineComponent({ name: 'StubOther', template: '<div />' });

afterEach(() => {
  clearExtensionRenderers();
});

describe('extension renderer registry', () => {
  it('looks up ext_uid:namespace first, then ext_uid', () => {
    registerExtensionRenderer('demo.stats', StubExt);
    expect(getExtensionRenderer('demo.stats', 'stats')).toBe(StubExt);
    expect(getExtensionRenderer('demo.stats', 'other')).toBe(StubExt);
    expect(getExtensionRenderer('demo.stats', null)).toBe(StubExt);
    expect(hasExtensionRenderer('demo.stats', 'stats')).toBe(true);
    expect(hasExtensionRenderer('nope', 'stats')).toBe(false);

    registerExtensionRenderer('demo.stats:stats', StubNamespace);
    expect(getExtensionRenderer('demo.stats', 'stats')).toBe(StubNamespace);
    expect(getExtensionRenderer('demo.stats', 'other')).toBe(StubExt);
    expect(getExtensionRenderer(' demo.stats ', ' stats ')).toBe(StubNamespace);
    expect(getExtensionRenderer('', 'stats')).toBeNull();
    expect(getExtensionRenderer('missing', 'stats')).toBeNull();
  });

  it('supports namespace-only registrations and lookup by camel ext keys', () => {
    registerExtensionRenderer('demo.stats:inventory', StubNamespace);
    expect(getExtensionRenderer('demo.stats', 'inventory')).toBe(StubNamespace);
    expect(getExtensionRenderer('demo.stats', 'stats')).toBeNull();
    expect(extensionRendererKeys('demo.stats', 'inventory')).toEqual([
      'demo.stats:inventory',
      'demo.stats',
    ]);
  });

  it('lists keys sorted, unregisters via cleanup and direct removal, and clears', () => {
    const off = registerExtensionRenderer('b.ext:items', StubNamespace);
    registerExtensionRenderer('a.ext', StubExt);
    expect(registeredExtensionRendererKeys()).toEqual(['a.ext', 'b.ext:items']);

    off();
    expect(getExtensionRenderer('b.ext', 'items')).toBeNull();
    expect(registeredExtensionRendererKeys()).toEqual(['a.ext']);

    unregisterExtensionRenderer('a.ext');
    expect(registeredExtensionRendererKeys()).toEqual([]);
    unregisterExtensionRenderer('a.ext');

    registerExtensionRenderer('c.ext', StubOther);
    clearExtensionRenderers();
    expect(registeredExtensionRendererKeys()).toEqual([]);
    expect(getExtensionRenderer('c.ext')).toBeNull();
  });

  it('rejects empty keys and replaces an existing registration for the same key', () => {
    expect(() => registerExtensionRenderer('   ', StubExt)).toThrow(
      'Extension renderer key must be a non-empty string',
    );
    registerExtensionRenderer('demo.stats', StubExt);
    registerExtensionRenderer('demo.stats', StubOther);
    expect(getExtensionRenderer('demo.stats')).toBe(StubOther);
    expect(registeredExtensionRendererKeys()).toEqual(['demo.stats']);
  });
});
