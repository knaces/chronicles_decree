// How wide the messages may get, as a share of the window, kept in this browser
// (every screen wants another width). The column fills the centre up to it, so
// panels that close give their room to the chat.
import { computed } from 'vue';
import { useLocalStorage } from '@vueuse/core';
import { ownKey } from '@/shared/ui-id';

export type ReadingWidthPreset = 'narrow' | 'default' | 'wide' | 'full';
/** A preset, or the share of the window (percent) a dragged edge left. */
export type ReadingWidth = ReadingWidthPreset | number;

export const READING_WIDTHS: readonly { value: ReadingWidthPreset; label: string }[] = [
  { value: 'narrow', label: 'Narrow' },
  { value: 'default', label: 'Default' },
  { value: 'wide', label: 'Wide' },
  { value: 'full', label: 'Full' },
];

// The rem part keeps a readable line where a share of a small window is tiny.
const PRESET_CSS: Record<ReadingWidthPreset, string> = {
  narrow: 'max(30vw, 38rem)',
  default: 'max(45vw, 48rem)',
  wide: 'max(62vw, 60rem)',
  full: '100%',
};
const MIN_PERCENT = 20;

export function readingWidthCss(width: unknown): string {
  if (typeof width === 'number' && Number.isFinite(width)) return `max(${width}vw, 20rem)`;
  return PRESET_CSS[width as ReadingWidthPreset] ?? PRESET_CSS.default;
}

const stored = useLocalStorage<{ width: ReadingWidth }>(ownKey('chronicles-reading-width'), {
  width: 'default',
});

export function useReadingWidth() {
  const width = computed<ReadingWidth>({
    get: () => stored.value.width,
    set: (next) => {
      stored.value = { width: next };
    },
  });
  const css = computed(() => readingWidthCss(width.value));

  /** Set the width in pixels; as wide as `available` means no limit. */
  function setPixels(pixels: number, available: number): void {
    if (pixels >= available) width.value = 'full';
    else width.value = Math.max(MIN_PERCENT, Math.round((pixels / window.innerWidth) * 1000) / 10);
  }

  return { width, css, setPixels };
}
