/**
 * OpenVue plugin wiring (consumed by `src/main.ts`).
 *
 * OpenVue components are imported by name from `openvue` (no global registration)
 * and their styles are runtime-injected by the config plugin once
 * `app.use(OpenVueConfig, openVueOptions)` runs. `main.ts` also registers each
 * plugin in `openVueServices` and the `v-tooltip` directive (`tooltipDirective`).
 * Socket components `<Toast />`, `<ConfirmDialog />`, and `<Dialog />` must be
 * mounted by the app root for the services to render.
 */
import { ConfirmationService, DialogService, ToastService, Tooltip } from 'openvue'
import type { PrimeVueConfiguration } from 'openvue/config'
import type { Preset } from '@openvue/themes'
import { appPreset } from './preset'

/** Dark-mode selector applied on `<html>` by `useTheme`. */
export const DARK_MODE_SELECTOR = '.app-dark'

export interface OpenVueThemeConfig {
  preset: Preset
  options: {
    darkModeSelector: string
  }
}

export interface OpenVueOptions extends Omit<PrimeVueConfiguration, 'theme'> {
  theme: OpenVueThemeConfig
}

/** Options passed to `app.use(OpenVueConfig, openVueOptions)` in `main.ts`. */
export const openVueOptions: OpenVueOptions = {
  ripple: true,
  theme: {
    preset: appPreset,
    options: {
      darkModeSelector: DARK_MODE_SELECTOR,
    },
  },
}

/** OpenVue service plugins; register each with `app.use(plugin)`. */
export const openVueServices = [ToastService, ConfirmationService, DialogService] as const

/** Tooltip directive; register with `app.directive('tooltip', tooltipDirective)`. */
export const tooltipDirective = Tooltip
