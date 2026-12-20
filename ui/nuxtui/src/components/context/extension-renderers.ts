// Trusted extension renderer registry (keyed `ext_uid:namespace` preferred,
// then `ext_uid`). Shipped registrations start empty; renderer components
// receive `{ records, definition, namespace, extUid }` and own their display
// only (never mutations). Reactive map replacement lets mounted viewers pick
// up registrations made after mount.
import { shallowRef } from 'vue';
import type { Component } from 'vue';
import type { ExtensionRecordView } from '@/contracts/wire.generated';
import type { ExtensionDefinition, ExtensionNamespaceDef } from './extension-helpers';

export interface ExtensionRendererProps {
  records: ExtensionRecordView[];
  definition: ExtensionDefinition | null;
  namespace: ExtensionNamespaceDef | null;
  extUid: string;
}

const renderers = shallowRef<Map<string, Component>>(new Map());

/** Candidate lookup keys: `extUid:namespace` first, then `extUid`. */
export function extensionRendererKeys(extUid: string, namespace?: string | null): string[] {
  const uid = typeof extUid === 'string' ? extUid.trim() : '';
  const ns = typeof namespace === 'string' ? namespace.trim() : '';
  if (!uid) return [];
  const keys: string[] = [];
  if (ns) keys.push(`${uid}:${ns}`);
  keys.push(uid);
  return keys;
}

/** Register a trusted renderer for a key; returns an unregister cleanup. */
export function registerExtensionRenderer(key: string, component: Component): () => void {
  const normalized = typeof key === 'string' ? key.trim() : '';
  if (!normalized) throw new Error('Extension renderer key must be a non-empty string');
  const next = new Map(renderers.value);
  next.set(normalized, component);
  renderers.value = next;
  return () => unregisterExtensionRenderer(normalized);
}

export function unregisterExtensionRenderer(key: string): void {
  const normalized = typeof key === 'string' ? key.trim() : '';
  if (!normalized || !renderers.value.has(normalized)) return;
  const next = new Map(renderers.value);
  next.delete(normalized);
  renderers.value = next;
}

/** Resolve the trusted renderer for an extension/namespace (null when none). */
export function getExtensionRenderer(
  extUid: string,
  namespace?: string | null,
): Component | null {
  for (const key of extensionRendererKeys(extUid, namespace)) {
    const component = renderers.value.get(key);
    if (component) return component;
  }
  return null;
}

export function hasExtensionRenderer(extUid: string, namespace?: string | null): boolean {
  return getExtensionRenderer(extUid, namespace) !== null;
}

export function registeredExtensionRendererKeys(): string[] {
  return [...renderers.value.keys()].sort((a, b) => a.localeCompare(b));
}

/** Remove every registered renderer (tests). */
export function clearExtensionRenderers(): void {
  renderers.value = new Map();
}
