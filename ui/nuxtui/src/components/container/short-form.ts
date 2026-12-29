// A form on a short screen: the bars above the fields move into the element that
// scrolls the fields, so they scroll away with them. The same element scrolls in
// both layouts, which keeps its place and its scrollbar, and the footer stays
// below it. The form's frame provides the place, its scrolling body fills it.
import { inject, provide, shallowRef, type InjectionKey, type ShallowRef } from 'vue';

/** A phone on its side (480px high at most) or a small one upright. */
export const SHORT_FORM_MEDIA_QUERY = '(max-height: 30rem), ((max-width: 40rem) and (max-height: 40rem))';

type BarsPlace = ShallowRef<HTMLElement | null>;
const BARS_PLACE_KEY: InjectionKey<BarsPlace | null> = Symbol('short-form-bars');

/** For the frame: where its scrolling body has room for the bars. */
export function provideBarsPlace(): BarsPlace {
  const place: BarsPlace = shallowRef(null);
  provide(BARS_PLACE_KEY, place);
  return place;
}

/** For the scrolling body: the ref of the element the bars go into, its first
 * child. A body further inside does not take them. */
export function useBarsPlace(): BarsPlace {
  const place = inject(BARS_PLACE_KEY, null) ?? shallowRef(null);
  provide(BARS_PLACE_KEY, null);
  return place;
}
