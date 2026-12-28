// @vitest-environment happy-dom
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { _api } from '@iconify/vue';
import { mount } from '@vue/test-utils';
import UIcon from '@nuxt/ui/components/Icon.vue';
// @ts-expect-error a module the Nuxt UI plugin generates
import appConfig from '#build/app.config';
// @ts-expect-error a module the Nuxt UI plugin generates
import { init } from 'virtual:nuxt-ui-icons';
import { describe, expect, it, vi } from 'vitest';
import { keepIconsLocal } from '@/app/local-icons';
import { icons } from '@/design/icons';

const built = new Set<string>();
init((name: string) => {
  built.add(name.replace(':', '-'));
  return true;
});

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sources(path);
    return /\.(ts|vue)$/.test(entry.name) ? [path] : [];
  });
}

const missing = (names: string[]) => [...new Set(names)].filter((name) => !built.has(name.replace(/^i-/, '')));

describe('icons', () => {
  it('has every icon of the app and of Nuxt UI in the build', () => {
    const written = sources('src').flatMap((file) => readFileSync(file, 'utf8').match(/\bi-lucide-[a-z0-9-]+/g) ?? []);
    const vendor = Object.values((appConfig as { ui: { icons: Record<string, string> } }).ui.icons);
    expect(written.length).toBeGreaterThan(50);
    expect(vendor.length).toBeGreaterThan(10);
    expect(missing([...Object.values(icons), ...written, ...vendor])).toEqual([]);
  });

  it('asks no server for one that is missing, and shows nothing', async () => {
    const asked = vi.fn(async () => new Response('{}'));
    _api.setFetch(asked);
    keepIconsLocal();
    const wrapper = mount(UIcon, { props: { name: 'i-lucide-no-such-icon' } });
    await new Promise((done) => setTimeout(done, 50));
    expect(asked).not.toHaveBeenCalled();
    expect(wrapper.find('path').exists()).toBe(false);
  });
});
