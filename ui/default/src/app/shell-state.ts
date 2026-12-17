// Ephemeral shell state shared between ShellLayout (mobile drawers), the
// header, and the workspace context bar (rail toggles with badges). Narrow
// drawers are one-at-a-time: a single drawer side value for the whole shell.
import { ref } from 'vue';

export type RailSide = 'left' | 'right';

export const drawerSide = ref<RailSide | null>(null);

export function toggleDrawerSide(side: RailSide): void {
  drawerSide.value = drawerSide.value === side ? null : side;
}

export function closeDrawerSide(): void {
  drawerSide.value = null;
}
