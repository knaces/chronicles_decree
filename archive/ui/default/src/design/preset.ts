/**
 * OpenVue theme preset for the default UI.
 *
 * Aura is kept unmodified (light/dark only, no custom palette or theme designer).
 * A thin `definePreset` wrapper gives one typed place to compose preset overrides
 * later without touching component code. Dark mode is selected by the `.app-dark`
 * class on `<html>` (see `useTheme.ts`).
 */
import { definePreset } from '@openvue/themes'
import type { Preset } from '@openvue/themes'
import Aura from '@openvue/themes/aura'

/** Aura preset wrapped via `definePreset`; typed through `openvue-themes-aura.d.ts`. */
export const appPreset: Preset = definePreset(Aura, {})
