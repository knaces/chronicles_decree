// App router (blueprint section 9). Routes are relative to the serving base
// (import.meta.env.BASE_URL); API calls stay origin-root absolute.
import { createRouter, createWebHistory } from 'vue-router';
import type { RouteLocationNormalized, RouteRecordRaw } from 'vue-router';
import { useDraftsStore, useSessionStore } from '@/stores';
import {
  DEFAULT_CONNECTIONS_TAB,
  DEFAULT_LIBRARY_KIND,
  DEFAULT_SERVER_TAB,
  DEFAULT_SETTINGS_TAB,
  normalizeConnectionsTab,
  LIBRARY_MUSIC,
  normalizeLibraryKind,
  normalizeServerTab,
  normalizeSettingsTab,
  resolveAdminRedirect,
  resolveAuthRedirect,
} from './guards';
import {
  CHAT_LOREBOOKS_ROUTE,
  CHAT_SETTINGS_ROUTE,
  chatPath,
  followChatRoute,
  isOpenChat,
  keepsChat,
  pageDraftKeys,
} from './chat-route';
import { resolveDocumentTitle } from './menus';
import { goToOwnUi, takeLandingMark } from './landing';
import { followPendingRoute } from './pending-route';

declare module 'vue-router' {
  interface RouteMeta {
    layout?: 'shell' | 'minimal';
    public?: boolean;
    /** Auth view to render on public auth routes: login, setup, invite, or step-up. */
    authMode?: 'login' | 'setup' | 'invite' | 'step_up';
    /** Admin-only route; non-admin authenticated users redirect to the chats root. */
    adminOnly?: boolean;
    title?: string;
  }
}

/** A page of the chat shows over it only, so a reload lands in the chat itself. */
function overItsChat(to: RouteLocationNormalized) {
  const chat = chatPath(String(to.params.id));
  return isOpenChat(chat) || { path: chat, replace: true };
}

const routes: RouteRecordRaw[] = [
  {
    path: '/',
    name: 'chats',
    component: () => import('@/views/ChatsView.vue'),
    meta: { layout: 'shell' },
  },
  {
    path: '/chat/:id',
    name: 'chat',
    component: () => import('@/views/ChatView.vue'),
    meta: { layout: 'shell', title: 'Chat' },
  },
  {
    path: '/chat/:id/settings',
    name: CHAT_SETTINGS_ROUTE,
    component: () => import('@/views/ChatSettingsView.vue'),
    meta: { layout: 'shell', title: 'Chat settings' },
    beforeEnter: overItsChat,
  },
  {
    path: '/chat/:id/lorebooks',
    name: CHAT_LOREBOOKS_ROUTE,
    component: () => import('@/views/ChatLorebooksView.vue'),
    meta: { layout: 'shell', title: 'Lorebooks of this chat' },
    beforeEnter: overItsChat,
  },
  {
    path: '/library/:kind?/:id?',
    name: 'library',
    component: () => import('@/views/LibraryView.vue'),
    meta: { layout: 'shell' },
    beforeEnter: (to) => {
      const rawKind = to.params.kind;
      if (rawKind === LIBRARY_MUSIC) return true;
      if (rawKind !== undefined && normalizeLibraryKind(rawKind) !== null) return true;
      const rawId = to.params.id;
      const id = Array.isArray(rawId) ? rawId[0] : rawId;
      return {
        name: 'library',
        params: {
          kind: DEFAULT_LIBRARY_KIND,
          ...(typeof id === 'string' && id.length > 0 ? { id } : {}),
        },
        query: to.query,
        replace: true,
      };
    },
  },
  {
    path: '/connections/:tab?',
    name: 'connections',
    component: () => import('@/views/ConnectionsView.vue'),
    meta: { layout: 'shell' },
    beforeEnter: (to) => {
      if (to.params.tab === undefined) return true;
      if (normalizeConnectionsTab(to.params.tab) !== null) return true;
      return {
        name: 'connections',
        params: { tab: DEFAULT_CONNECTIONS_TAB },
        query: to.query,
        replace: true,
      };
    },
  },
  {
    path: '/activity',
    name: 'activity',
    component: () => import('@/views/ActivityView.vue'),
    meta: { layout: 'shell' },
  },
  {
    path: '/settings/:tab?',
    name: 'settings',
    component: () => import('@/views/SettingsView.vue'),
    meta: { layout: 'shell' },
    beforeEnter: (to) => {
      if (to.params.tab === undefined) return true;
      if (normalizeSettingsTab(to.params.tab) !== null) return true;
      return {
        name: 'settings',
        params: { tab: DEFAULT_SETTINGS_TAB },
        query: to.query,
        replace: true,
      };
    },
  },
  {
    path: '/server/:tab?',
    name: 'server',
    component: () => import('@/views/ServerView.vue'),
    meta: { layout: 'shell', adminOnly: true },
    beforeEnter: (to) => {
      if (to.params.tab === undefined) return true;
      if (normalizeServerTab(to.params.tab) !== null) return true;
      return { name: 'server', params: { tab: DEFAULT_SERVER_TAB }, replace: true };
    },
  },
  {
    path: '/popout/:surface',
    name: 'popout',
    component: () => import('@/views/PopoutView.vue'),
    meta: { layout: 'minimal' },
  },
  {
    path: '/login',
    name: 'login',
    component: () => import('@/views/AuthView.vue'),
    meta: { layout: 'minimal', public: true, authMode: 'login', title: 'Log in' },
  },
  {
    path: '/setup',
    name: 'setup',
    component: () => import('@/views/AuthView.vue'),
    meta: { layout: 'minimal', public: true, authMode: 'setup', title: 'Set up' },
  },
  {
    path: '/invite/:token?',
    name: 'invite',
    component: () => import('@/views/AuthView.vue'),
    meta: { layout: 'minimal', public: true, authMode: 'invite', title: 'Accept invitation' },
  },
  {
    path: '/step-up',
    name: 'stepUp',
    component: () => import('@/views/AuthView.vue'),
    meta: { layout: 'minimal', public: true, authMode: 'step_up', title: 'Verify your session' },
  },
  {
    path: '/:pathMatch(.*)*',
    name: 'notFound',
    component: () => import('@/views/NotFoundView.vue'),
    meta: { layout: 'minimal', title: 'Not found' },
  },
];

if (import.meta.env.DEV) {
  routes.push({ path: '/dev/skeletons', name: 'skeletons', component: () => import('@/dev/SkeletonsView.vue'), meta: { layout: 'minimal', public: true, title: 'Skeleton gallery' } });
}

export const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes,
  scrollBehavior(to, from, savedPosition) {
    if (savedPosition) return savedPosition;
    // Same chat with only a query change (e.g. ?turn=, ?tab=): keep the scroll.
    if (
      to.name === 'chat' &&
      from.name === 'chat' &&
      to.params.id === from.params.id &&
      to.path === from.path
    ) {
      return false;
    }
    return { top: 0 };
  },
});

router.beforeEach(async (to, from) => {
  const unmarked = takeLandingMark(to);
  if (unmarked !== null) return unmarked;
  const session = useSessionStore();
  if (!session.initialized) await session.bootstrap();
  const redirect = resolveAuthRedirect(to, {
    initialized: session.initialized,
    supported: session.supported,
    authenticated: session.authenticated,
    needsSetup: session.needsSetup,
    stepUpRequired: session.stepUpRequired,
    state: session.state,
  });
  if (redirect !== null) return redirect;
  const adminRedirect = resolveAdminRedirect(to, session.authenticated, session.isAdmin);
  if (adminRedirect !== null) return adminRedirect;
  if (session.authenticated && (await goToOwnUi(to.fullPath))) return false;
  // Leave guard: only for actual path changes away from dirty drafts. Query-only
  // changes keep the page; auth/admin redirects are handled above and re-enter
  // the guard on the redirect target when it leaves dirty drafts.
  if (from.matched.length > 0 && to.path !== from.path) {
    // A page opens over its chat and closes back to it: the chat's drafts stay.
    const staysInChat = keepsChat(to.name) && (to.name !== 'chat' || isOpenChat(to.path));
    if (staysInChat && from.name === 'chat') return true;
    const drafts = useDraftsStore();
    if (drafts.hasDirty) {
      const proceed = await drafts.requestLeave(
        staysInChat ? pageDraftKeys(drafts.dirtyKeys) : undefined,
      );
      if (!proceed) return false;
    }
  }
  return true;
});
followPendingRoute(router);

router.afterEach((to, _from, failure) => {
  if (!failure) followChatRoute(to);
  if (typeof document === 'undefined') return;
  document.title = resolveDocumentTitle(to);
});
