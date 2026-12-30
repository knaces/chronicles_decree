/**
 * Nuxt UI theme configuration (consumed by vite.config.ts -> `ui()` plugin
 * options). One theme owner: this file, theme.css, and the Vite `ui` option.
 *
 * Verified @nuxt/ui 4.13.3 shapes:
 * - `NuxtUIOptions.theme`: `{ colors, transitions, unstyled, defaultVariants, prefix }`
 *   (dist/module.d.mts / dist/unplugin.d.mts) drives generated `#build/ui/*`
 *   theme files and `ui.css`.
 * - `NuxtUIOptions.ui`: AppConfigUI (`{ colors, icons, prefix, tv } & TVConfig<typeof ui>`)
 *   merges over the default app config and is exposed at runtime through the
 *   `#build/app.config` virtual module (dist/unplugin.mjs AppConfigPlugin +
 *   defu `{ ui: options.ui }` over `getDefaultConfig(options.theme)`).
 *   Components consume it as `tv({ extend: theme, ...appConfig.ui?.<component> })`
 *   (e.g. dist/runtime/components/ChatReasoning.vue).
 *
 * Note: in the Vite unplugin, `options.ui` does NOT rewrite the generated
 * `node_modules/.nuxt-ui/ui/*.ts` files (getTemplates only reads `options.theme`;
 * `uiConfig` is used solely for the icon union in types/ui.d.ts). Component
 * theme overrides therefore take effect at runtime through `#build/app.config`
 * and tailwind-merge conflict resolution, never by editing generated files.
 */
import type { NuxtUIOptions } from '@nuxt/ui/vite';
import { icons } from './icons.ts';

type ThemeOptions = NonNullable<NuxtUIOptions['theme']>;
type AppConfigUI = NonNullable<NuxtUIOptions['ui']>;

/**
 * UChatReasoning body override. The vendor theme body class is
 * `max-h-[200px] pt-2 overflow-y-auto text-sm text-dimmed whitespace-pre-wrap focus:outline-none`;
 * max-h-none and overflow-visible win tailwind-merge conflicts against it at
 * runtime, removing the internal max-height/scroll (single timeline scroll, no
 * nested scroll). Reasoning is monospace per docs/design-system.md.
 */
export const chatReasoningUi = {
  slots: {
    body: 'font-mono pt-2 text-sm text-dimmed whitespace-pre-wrap focus:outline-none max-h-none overflow-visible',
  },
} as const;

/**
 * Lists of choices are as wide as their longest name, from the width of the
 * control up to the screen; a name that still does not fit wraps. `text-clip`
 * displaces the vendor `truncate`. Virtualized lists cannot do this (their rows
 * are positioned at estimated heights), so choice lists are not virtualized.
 */
const wrappedItem = {
  itemLabel: 'text-clip whitespace-normal wrap-anywhere',
  itemDescription: 'text-clip whitespace-normal wrap-anywhere',
} as const;
const selectContent =
  'w-auto min-w-(--reka-select-trigger-width) max-w-(--reka-select-content-available-width)';
const comboboxContent =
  'w-auto min-w-(--reka-combobox-trigger-width) max-w-(--reka-combobox-content-available-width)';

// Under the mouse everything clickable gets darker by a step that shows on the
// page and on a card alike. The vendor uses `bg-elevated`, the color of a card.
const hoverFill = 'hover:bg-accented/75 active:bg-accented/75';
const neutralButtonFill =
  'bg-accented/80 hover:bg-[color-mix(in_oklab,var(--ui-bg-accented),var(--ui-bg-inverted)_10%)] active:bg-[color-mix(in_oklab,var(--ui-bg-accented),var(--ui-bg-inverted)_10%)] disabled:bg-accented/80 aria-disabled:bg-accented/80';
const menuItem = {
  active: {
    false: {
      item: 'data-highlighted:before:bg-accented/75 data-[state=open]:before:bg-accented/75',
    },
  },
} as const;
const choiceItem = 'data-highlighted:not-data-disabled:before:bg-accented/75';

/**
 * `theme` plugin option: color aliases exposed to components and the default
 * variant applied to components whose own default is primary/md.
 */
export const theme: ThemeOptions = {
  colors: ['primary', 'secondary', 'success', 'info', 'warning', 'error'],
  transitions: true,
  defaultVariants: {
    color: 'primary',
    size: 'md',
  },
};

/**
 * AppConfigUI (`ui` plugin option): palette mapping (primary = restrained
 * violet, secondary = indigo, neutral = warm stone; standard semantic
 * success/warning/error/info) plus component theme overrides.
 */
export const appConfigUi: AppConfigUI = {
  colors: {
    primary: 'violet',
    secondary: 'indigo',
    success: 'green',
    info: 'blue',
    warning: 'yellow',
    error: 'red',
    neutral: 'stone',
  },
  // Ordinary application pages fill their host instead of inheriting the
  // marketing-page grid/spacing. The consumer chooses the body scroll owner.
  page: {
    slots: {
      root: 'flex min-h-0 min-w-0 flex-1 flex-col bg-default text-default lg:flex lg:gap-0',
      center: 'flex min-h-0 min-w-0 flex-1 flex-col',
    },
  },
  pageHeader: {
    slots: {
      root: 'shrink-0 px-3 py-2 sm:px-4',
      wrapper: 'flex-row flex-wrap items-center justify-between gap-2 lg:flex-row',
      title: 'text-heading-sm sm:text-heading-sm font-semibold',
      description: 'text-meta text-muted',
    },
    variants: {
      title: {
        true: { description: 'mt-1' },
      },
    },
  },
  pageBody: {
    base: 'flex min-h-0 min-w-0 flex-1 flex-col mt-0 pb-0 space-y-0',
  },
  chatReasoning: chatReasoningUi,
  // The vendor fills a soft or subtle neutral button with `bg-elevated`, which
  // is white on near-white paper here; `bg-accented` reads as a button.
  // Cards stand on the page instead of being outlines on it.
  card: { variants: { variant: { outline: { root: 'bg-elevated' } } } },
  button: {
    compoundVariants: [
      { color: 'neutral', variant: 'soft', class: neutralButtonFill },
      { color: 'neutral', variant: 'subtle', class: neutralButtonFill },
      // More tint would make its own text hard to read, so a line shows it instead.
      { color: 'primary', variant: 'soft', class: 'not-disabled:hover:ring not-disabled:hover:ring-inset not-disabled:hover:ring-primary/50' },
      { color: 'primary', variant: 'subtle', class: 'not-disabled:hover:ring-primary/70' },
      { color: 'neutral', variant: 'ghost', class: hoverFill },
      { color: 'neutral', variant: 'outline', class: hoverFill },
    ],
  },
  select: {
    slots: { content: selectContent, item: choiceItem, ...wrappedItem },
    variants: { variant: { outline: 'hover:bg-accented/75' } },
  },
  selectMenu: {
    slots: { content: comboboxContent, item: choiceItem, ...wrappedItem },
    variants: { variant: { outline: 'hover:bg-accented/75' } },
  },
  inputMenu: { slots: { content: comboboxContent, item: choiceItem, ...wrappedItem } },
  dropdownMenu: {
    slots: { content: 'max-w-(--reka-dropdown-menu-content-available-width)', ...wrappedItem },
    variants: menuItem,
  },
  contextMenu: { variants: menuItem },
  commandPalette: { variants: { active: { false: { item: choiceItem } } } },
  fileUpload: { compoundVariants: [{ interactive: true, disabled: false, class: 'hover:bg-accented/75' }] },
  listbox: { slots: { item: choiceItem } },
  // A touch-sized switch or checkbox keeps its control level with its label.
  switch: { slots: { root: 'items-center' } },
  checkbox: { slots: { root: 'items-center' } },
};

/** Options passed to `ui()` from `@nuxt/ui/vite` in vite.config.ts. */
export const nuxtUiOptions = {
  components: false,
  autoImport: false,
  // app/color-mode.ts binds light and dark under this interface's own key.
  colorMode: false,
  // Local-first: every glyph ships in the build. Without this, app icons are
  // fetched from the public Iconify API at runtime and render blank offline.
  icon: { clientBundle: { icons: Object.values(icons), scan: true } },
  theme,
  ui: appConfigUi,
} satisfies NuxtUIOptions;
