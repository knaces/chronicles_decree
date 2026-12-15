// The generated shortcut sheet (ui-foundation.md 13.3, D-14). A module store
// owns the open flag so any surface (the `?` binding, a menu entry) can open it
// with no context; `ShortcutHelp` mounts once inside the shell and is the only
// reader. Rows come from `helpEntries()`, never a hand-written list, so a new
// binding appears without editing this file.
//
// Load-bearing rules:
// - One `overlayStack` entry while open (`kind: "dialog"`, `onEsc` closes the
//   sheet), so one Escape closes exactly the sheet and the layer beneath stays
//   open. The Modal passes `closeOnEscape={false}`: Mantine answers Escape at
//   window capture, before `overlayStack` sees the key, so its handler would
//   close the sheet and release the entry for the next capture pass to close
//   the window or navigate away beneath it.
// - A Mantine `Modal` in a component, not a second dialog helper: the sheet
//   owns no confirm/prompt behavior, so `shell/dialogs.tsx` stays the only
//   `modals` caller.

import { useEffect, useSyncExternalStore } from "react";
import type { ReactElement } from "react";
import { Box, Group, Kbd, Modal, Stack, Text } from "@mantine/core";
import { chordLabel, helpEntries } from "./key-scope";
import type { HelpEntry } from "./key-scope";
import { overlayStack } from "./overlay-stack";

let open = false;
const listeners = new Set<() => void>();

function publish(): void {
  for (const listener of [...listeners]) listener();
}

/** Opens the one sheet; a second open is the same sheet. */
export function openShortcutHelp(): void {
  if (open) return;
  open = true;
  publish();
}

/** Idempotent: overlay `onEsc`, the close button, and the backdrop all land here. */
export function closeShortcutHelp(): void {
  if (!open) return;
  open = false;
  publish();
}

export function isShortcutHelpOpen(): boolean {
  return open;
}

/** Test/inspection seam; the component subscribes through `useSyncExternalStore`. */
export function subscribeShortcutHelp(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Groups in first-registration order; rows keep their registration order. */
function groupsOf(entries: readonly HelpEntry[]): Array<{ group: string; rows: HelpEntry[] }> {
  const groups = new Map<string, HelpEntry[]>();
  for (const entry of entries) {
    const rows = groups.get(entry.group);
    if (rows) rows.push(entry);
    else groups.set(entry.group, [entry]);
  }
  return [...groups.entries()].map(([group, rows]) => ({ group, rows }));
}

export function ShortcutHelp(): ReactElement {
  const opened = useSyncExternalStore(subscribeShortcutHelp, isShortcutHelpOpen);

  useEffect(() => {
    if (!opened) return undefined;
    const id = overlayStack.push({ kind: "dialog", onEsc: closeShortcutHelp });
    return () => overlayStack.remove(id);
  }, [opened]);

  const groups = opened ? groupsOf(helpEntries()) : [];

  return (
    <Modal
      opened={opened}
      onClose={closeShortcutHelp}
      closeOnEscape={false}
      title="Keyboard shortcuts"
      centered
      size="lg"
    >
      <Stack gap="md" data-ui-shortcut-help>
        {groups.map(({ group, rows }) => (
          <Box key={group} data-ui-shortcut-group={group}>
            <Text size="xs" fw={600} c="dimmed" tt="uppercase">
              {group}
            </Text>
            <Stack gap={6} mt="xs">
              {rows.map((entry) => (
                <Group
                  key={entry.id}
                  justify="space-between"
                  gap="sm"
                  wrap="nowrap"
                  data-ui-shortcut-row={entry.id}
                >
                  <Text size="sm">{entry.label}</Text>
                  <Kbd>{chordLabel(entry.chord)}</Kbd>
                </Group>
              ))}
            </Stack>
          </Box>
        ))}
      </Stack>
    </Modal>
  );
}
