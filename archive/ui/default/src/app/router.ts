// App router (blueprint section 9). Routes are relative to the serving base
// (import.meta.env.BASE_URL); API calls stay origin-root absolute.
import { createRouter, createWebHistory } from 'vue-router';
import type { RouteRecordRaw } from 'vue-router';
import { useSessionStore } from '@/stores';
import {
  DEFAULT_LIBRARY_KIND,
  normalizeLibraryKind,
  resolveAdminRedirect,
  resolveAuthRedirect,
} from './guards';

declare module 'vue-router' {
  interface RouteMeta {
    layout?: 'shell' | 'minimal';
    public?: boolean;
    /** Auth view to render on public auth routes: login, setup, invite, or step-up. */
    authMode?: 'login' | 'setup' | 'invite' | 'step_up';
    /** Admin-only route; non-admin authenticated users redirect to the explorer. */
    adminOnly?: boolean;
    title?: string;
  }
}

const routes: RouteRecordRaw[] = [
  {
    path: '/',
    name: 'landing',
    component: () => import('@/views/LandingView.vue'),
    meta: { layout: 'shell', title: 'Explorer' },
  },
  {
    path: '/chat/:id',
    name: 'chat',
    component: () => import('@/views/ChatView.vue'),
    meta: { layout: 'shell', title: 'Chat' },
  },
  {
    path: '/library/:kind',
    name: 'library',
    component: () => import('@/views/LibraryView.vue'),
    meta: { layout: 'shell', title: 'Library' },
    beforeEnter: (to) => {
      const kind = normalizeLibraryKind(to.params.kind);
      if (kind) return true;
      return {
        name: 'library',
        params: { kind: DEFAULT_LIBRARY_KIND },
        query: to.query,
        replace: true,
      };
    },
  },
  {
    path: '/connections',
    name: 'connections',
    component: () => import('@/views/ConnectionsView.vue'),
    meta: { layout: 'shell', title: 'Connections' },
  },
  {
    path: '/quick-replies',
    name: 'quickReplies',
    component: () => import('@/views/QuickRepliesView.vue'),
    meta: { layout: 'shell', title: 'Quick replies' },
  },
  {
    path: '/profile',
    name: 'profile',
    component: () => import('@/views/ProfileView.vue'),
    meta: { layout: 'shell', title: 'Profile' },
  },
  {
    path: '/account',
    name: 'account',
    component: () => import('@/views/AccountView.vue'),
    meta: { layout: 'shell', title: 'Account' },
  },
  {
    path: '/users',
    name: 'users',
    component: () => import('@/views/UsersView.vue'),
    meta: { layout: 'shell', title: 'Users', adminOnly: true },
  },
  {
    path: '/settings/:tab?',
    name: 'settings',
    component: () => import('@/views/settings/SettingsView.vue'),
    meta: { layout: 'shell', title: 'Settings' },
  },
  {
    path: '/popout/:surface',
    name: 'popout',
    component: () => import('@/views/PopoutView.vue'),
    meta: { layout: 'minimal', title: 'Surface' },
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
    path: '/invite/:token',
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
    path: '/kitchen-sink',
    name: 'kitchenSink',
    component: () => import('@/views/KitchenSinkView.vue'),
    meta: { layout: 'shell', title: 'Kitchen sink' },
  },
  {
    path: '/:pathMatch(.*)*',
    name: 'notFound',
    component: () => import('@/views/NotFoundView.vue'),
    meta: { layout: 'minimal', title: 'Not found' },
  },
];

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

router.beforeEach(async (to) => {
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
  return adminRedirect === null ? true : adminRedirect;
});

const APP_NAME = 'Chronicles Decree';

router.afterEach((to) => {
  if (typeof document === 'undefined') return;
  const title = typeof to.meta.title === 'string' ? to.meta.title : '';
  document.title = title ? `${title} - ${APP_NAME}` : APP_NAME;
});
