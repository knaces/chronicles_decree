/**
 * Type bridge for `@openvue/themes/aura`.
 *
 * The package's bundled `aura/index.d.ts` declares only token interfaces, while
 * the runtime module exports the Aura preset as its default export. Declaring
 * that default here keeps `import Aura from '@openvue/themes/aura'` typed with
 * or without `esModuleInterop` / `allowSyntheticDefaultImports`.
 */
declare module '@openvue/themes/aura' {
  import type { Preset } from '@openvue/themes'
  const Aura: Preset
  export default Aura
}
