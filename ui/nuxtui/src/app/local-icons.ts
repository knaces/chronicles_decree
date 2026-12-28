import { _api } from '@iconify/vue';

/**
 * Icons come from the build only. For a name it lacks, the icon component would
 * ask the public Iconify server; now it is told "not found" and shows nothing.
 */
export function keepIconsLocal(): void {
  _api.setFetch(async () => new Response(null, { status: 404 }));
}
