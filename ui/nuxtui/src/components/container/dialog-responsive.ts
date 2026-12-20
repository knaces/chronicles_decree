// Responsive class contracts shared by DialogContainer, DraggableDialog's
// UModal shell, and DialogSurface. Breakpoint contract stays Tailwind's md
// (768px): below md, modal dialogs fill the viewport (full width/height, no
// floating margins). Important variants override the vendor theme's centered
// floating shell without touching the vendor fullscreen prop behavior or the
// desktop layout.

/** Classes applied to the vendor UModal content for non-draggable modals. */
export const MODAL_RESPONSIVE_CLASS =
  'max-md:inset-0! max-md:translate-x-0! max-md:translate-y-0! max-md:h-full! max-md:w-full! max-md:max-w-none! max-md:max-h-none! max-md:rounded-none! max-md:shadow-none! max-md:ring-0!';

/** Classes applied to DraggableDialog's floating DialogSurface below md. */
export const FLOATING_DIALOG_RESPONSIVE_CLASS =
  'max-md:inset-0! max-md:h-full! max-md:max-h-none! max-md:w-full! max-md:max-w-none! max-md:rounded-none! max-md:border-0! max-md:shadow-none!';
