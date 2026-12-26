// Responsive class contracts for native UModal content and the draggable
// DialogSurface exception. Breakpoint contract stays Tailwind's md (768px):
// below md, modal dialogs fill the viewport without floating margins. The
// native slideover remains edge-anchored through its vendor layout.

/** Classes applied to the vendor UModal content for non-draggable modals. */
export const MODAL_RESPONSIVE_CLASS =
  'max-md:inset-0! max-md:translate-x-0! max-md:translate-y-0! max-md:h-full! max-md:w-full! max-md:max-w-none! max-md:max-h-none! max-md:rounded-none! max-md:shadow-none! max-md:ring-0!';

/** A modal that holds a whole page: as much of the window as leaves the rest visible. */
export const MODAL_PAGE_CLASS =
  'md:h-[92dvh] md:max-h-none md:w-[min(96vw,90rem)] md:max-w-none';

/** Classes applied to DraggableDialog's floating DialogSurface below md. */
export const FLOATING_DIALOG_RESPONSIVE_CLASS =
  'max-md:inset-0! max-md:h-full! max-md:max-h-none! max-md:w-full! max-md:max-w-none! max-md:rounded-none! max-md:border-0! max-md:shadow-none!';
