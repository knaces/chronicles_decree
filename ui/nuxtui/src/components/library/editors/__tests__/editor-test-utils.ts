// Shared test mount/settle/DOM helpers for the Library editor component tests.
import { expect } from 'vitest';
import { h, nextTick } from 'vue';
import type { Component } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import type { VueWrapper } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import UApp from '@nuxt/ui/components/App.vue';
import type { SurfaceContext } from '@/surfaces/types';
import { setTags } from '@/components/library/editors/__tests__/tag-field';

export interface MountedEditor {
  app: VueWrapper;
  pinia: ReturnType<typeof createPinia>;
}

export function mountEditor(
  component: Component,
  context?: SurfaceContext,
): MountedEditor {
  const pinia = createPinia();
  setActivePinia(pinia);
  const app = mount(UApp, {
    props: { toaster: null },
    global: { plugins: [pinia] },
    slots: {
      default: () => h(component, { context }),
    },
    attachTo: document.body,
  });
  return { app, pinia };
}

export async function settle(): Promise<void> {
  await nextTick();
  await nextTick();
  await flushPromises();
  await nextTick();
}

export function query<T extends Element = HTMLElement>(selector: string): T {
  const element = document.body.querySelector<T>(selector);
  expect(element, `missing ${selector}`).not.toBeNull();
  return element as T;
}

export function queryAll<T extends Element = HTMLElement>(selector: string): T[] {
  return Array.from(document.body.querySelectorAll<T>(selector));
}

export function queryOuterFooter<T extends Element = HTMLElement>(selector: string): T {
  const element = queryAll<T>(selector).find((candidate) => !candidate.closest('[data-entry-footer-host]'));
  expect(element, `missing outer footer ${selector}`).toBeDefined();
  return element as T;
}

export function clickOuterFooter(selector: string): void {
  queryOuterFooter<HTMLButtonElement>(selector).click();
}

export function setInput(selector: string, value: string): void {
  if (setTags(selector, value)) return;
  const element = query<HTMLInputElement | HTMLTextAreaElement>(selector);
  element.value = value;
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

export function pressKey(selector: string, key: string): void {
  query(selector).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
}

export function clickButton(selector: string): void {
  query<HTMLButtonElement>(selector).click();
}

export async function clickTab(label: string): Promise<void> {
  const tab = queryAll('[role="tab"]').find((node) => node.textContent?.trim() === label);
  expect(tab, `tab ${label}`).toBeDefined();
  tab!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
  await settle();
}
