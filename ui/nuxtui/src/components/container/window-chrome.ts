// Injected window-host chrome for surfaces whose body owns the container
// (e.g. window-hosted `library.editor` renders EditorShell's AppContainer as
// the single window chrome). PopoutView provides it; container components
// consume it as presentational config (no stores/views imports).
import type { InjectionKey } from 'vue';

export interface WindowChromeDock {
  label: string;
  ariaLabel: string;
  onClick: () => void;
}

export interface WindowChrome {
  closable?: boolean;
  close?: () => void;
  dock?: WindowChromeDock | null;
}

export const WINDOW_CHROME_KEY: InjectionKey<WindowChrome> = Symbol('nuxtui-window-chrome');
