// Responsive class contracts for native UModal content. Breakpoint contract
// stays Tailwind's md (768px): below md, modal dialogs fill the viewport without
// floating margins. The native slideover remains edge-anchored through its
// vendor layout.

/** Classes applied to the vendor UModal content. */
export const MODAL_RESPONSIVE_CLASS =
  'max-md:inset-0! max-md:translate-x-0! max-md:translate-y-0! max-md:h-full! max-md:w-full! max-md:max-w-none! max-md:max-h-none! max-md:rounded-none! max-md:shadow-none! max-md:ring-0!';

/** A modal that holds a whole page: as much of the window as leaves the rest visible. */
export const MODAL_PAGE_CLASS =
  'md:h-[92dvh] md:max-h-none md:w-[min(96vw,90rem)] md:max-w-none';
