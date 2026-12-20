// Pure route-guard and layout helpers (unit-tested without a router).

import { LIBRARY_VIEW_KINDS, isLibraryViewKind } from '@/shared/entity-kinds';
import type { LibraryViewKind } from '@/shared/entity-kinds';

export const LIBRARY_KINDS = LIBRARY_VIEW_KINDS;
export type LibraryKind = LibraryViewKind;
export const DEFAULT_LIBRARY_KIND: LibraryKind = 'universes';

export function normalizeLibraryKind(raw: unknown): LibraryKind | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return isLibraryViewKind(value) ? value : null;
}

export const CONNECTIONS_TABS = ['connections', 'defaults', 'global-queue', 'images'] as const;
export type ConnectionsTab = (typeof CONNECTIONS_TABS)[number];
export const DEFAULT_CONNECTIONS_TAB: ConnectionsTab = 'connections';

export function normalizeConnectionsTab(raw: unknown): ConnectionsTab | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return null;
  return (CONNECTIONS_TABS as readonly string[]).includes(value)
    ? (value as ConnectionsTab)
    : null;
}

export const SETTINGS_TABS = [
  'appearance',
  'scroll',
  'compression',
  'regex',
  'shared',
  'account',
  'admin',
  'debug',
  'about',
] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number];
export const DEFAULT_SETTINGS_TAB: SettingsTab = 'appearance';

/** Resolve a settings tab slug; unknown or admin-hidden tabs return null. */
export function normalizeSettingsTab(raw: unknown, isAdmin = false): SettingsTab | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return null;
  if (!(SETTINGS_TABS as readonly string[]).includes(value)) return null;
  if (value === 'admin' && !isAdmin) return null;
  return value as SettingsTab;
}

export interface GuardSessionState {
  initialized: boolean;
  supported: boolean;
  authenticated: boolean;
  needsSetup: boolean;
  stepUpRequired: boolean;
  state: string;
}

export interface GuardRouteLike {
  path: string;
  fullPath?: string;
  name?: unknown;
  meta?: { public?: boolean; authMode?: string; layout?: string; adminOnly?: boolean };
  params?: Record<string, unknown>;
  query?: Record<string, unknown>;
}

export type GuardRedirect = string | { path: string; query?: Record<string, string> };

/**
 * Decide whether a navigation must be redirected by the auth gate.
 * Returns null when the route may proceed. Boot/error screens are owned by
 * App.vue, so guards stand down while the session is not ready.
 */
export function resolveAuthRedirect(
  to: GuardRouteLike,
  session: GuardSessionState,
): GuardRedirect | null {
  if (!session.supported) return null;
  if (!session.initialized) return null;
  if (session.state === 'booting' || session.state === 'error') return null;

  const isPublic = to.meta?.public === true;
  const stepUpRoute = to.meta?.authMode === 'step_up' || isStepUpPath(to.path);
  const fullPath = to.fullPath ?? to.path;

  if (isPublic) {
    if (session.authenticated) {
      if (!stepUpRoute) return '/';
      const target = safeRedirectTarget(to.query?.redirect);
      return isStepUpPath(target) ? '/' : target;
    }
    if (stepUpRoute) {
      return session.stepUpRequired ? null : '/login';
    }
    if (session.stepUpRequired) {
      return { path: '/step-up', query: { redirect: fullPath } };
    }
    return null;
  }
  if (session.authenticated) return null;

  if (session.stepUpRequired) {
    const canRedirect =
      fullPath.length > 0 &&
      fullPath.startsWith('/') &&
      !fullPath.startsWith('//') &&
      fullPath !== '/' &&
      !isStepUpPath(fullPath);
    if (!canRedirect) return '/step-up';
    return { path: '/step-up', query: { redirect: fullPath } };
  }

  if (session.needsSetup || session.state === 'needs_setup') return '/setup';

  const canRedirect =
    fullPath.length > 0 &&
    fullPath.startsWith('/') &&
    !fullPath.startsWith('//') &&
    fullPath !== '/' &&
    fullPath !== '/login' &&
    !fullPath.startsWith('/login?') &&
    fullPath !== '/setup' &&
    !fullPath.startsWith('/setup?');
  if (!canRedirect) return '/login';
  return { path: '/login', query: { redirect: fullPath } };
}

/**
 * Decide whether an authenticated navigation must be redirected by the admin
 * gate. Unauthenticated requests return null because the auth guard owns that
 * redirect; admin-only routes send non-admins back to the chats root.
 */
export function resolveAdminRedirect(
  to: GuardRouteLike,
  authenticated: boolean,
  isAdmin: boolean,
): string | null {
  if (to.meta?.adminOnly !== true) return null;
  if (!authenticated) return null;
  return isAdmin ? null : '/';
}

/** Accept only same-origin app paths as post-auth redirect targets. */
export function safeRedirectTarget(raw: unknown): string {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string' || value.length === 0) return '/';
  if (!value.startsWith('/') || value.startsWith('//')) return '/';
  if (value.includes('\\')) return '/';
  return value;
}

function isStepUpPath(path: string): boolean {
  return path === '/step-up' || path.startsWith('/step-up?');
}

/** Layout selected for a route: minimal for auth/popout/not-found or anonymous viewers. */
export function routeLayout(
  meta: { layout?: string } | undefined,
  authenticated: boolean,
): 'shell' | 'minimal' {
  if (!authenticated) return 'minimal';
  if (meta?.layout === 'minimal') return 'minimal';
  return 'shell';
}
