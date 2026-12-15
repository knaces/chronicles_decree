// Universe Images tab (ui-collections-guided.md 6.7). Gallery child commands
// write the folder through the entity routes and the returned card replaces the
// draft's images while its envelope token is adopted, so the next parent Save
// does not 409 against our own gallery write.

import { useState } from "react";
import type { ReactElement } from "react";
import { Stack, Text } from "@mantine/core";
import {
  primaryUniverseImage,
  removeUniverseImage,
  updateUniverseImage,
  uploadUniverseImage,
} from "../../../../api/entities";
import type { UniverseCard } from "../../../../api/entities";
import { errorMessage } from "../payload";
import { Gallery } from "../gallery";

/** Everything the Images tab needs from the card surface. */
export interface ImagesSectionProps {
  value: UniverseCard;
  /** The persisted card name; `null` in create mode. */
  canonName: string | null;
  editable: boolean;
  onAdopted(card: UniverseCard): void;
  onBusyChange(busy: boolean): void;
  onNotice(message: { tone: "info" | "error"; message: string } | null): void;
}

/** Card gallery: upload, tags/note, primary, remove. */
export function ImagesSection({
  value,
  canonName,
  editable,
  onAdopted,
  onBusyChange,
  onNotice,
}: ImagesSectionProps): ReactElement {
  const [busy, setBusy] = useState(false);

  const run = (task: () => Promise<UniverseCard>): void => {
    if (!canonName || !editable) return;
    setBusy(true);
    onBusyChange(true);
    onNotice(null);
    void (async () => {
      try {
        const card = await task();
        onAdopted(card);
      } catch (error) {
        onNotice({ tone: "error", message: errorMessage(error) });
      } finally {
        setBusy(false);
        onBusyChange(false);
      }
    })();
  };

  const handlers =
    canonName && editable
      ? {
          upload: (file: File, tags: string[], note: string) =>
            Promise.resolve(run(() => uploadUniverseImage(canonName, file, tags, note))),
          update: (file: string, tags: string[], note: string) =>
            Promise.resolve(run(() => updateUniverseImage(canonName, file, tags, note))),
          remove: (file: string) =>
            Promise.resolve(run(() => removeUniverseImage(canonName, file))),
          primary: (file: string) =>
            Promise.resolve(run(() => primaryUniverseImage(canonName, file))),
        }
      : null;

  return (
    <Stack gap="sm">
      <Text size="sm" fw={600}>
        Images
      </Text>
      <Gallery
        images={value.images ?? []}
        url={(file) =>
          canonName
            ? `/universes/${encodeURIComponent(canonName)}/images/${encodeURIComponent(file)}`
            : ""
        }
        handlers={handlers}
        busy={busy}
        disabledReason={
          !canonName
            ? "Save the universe first to add images."
            : !editable
              ? "Template universes are read-only; copy the universe to add images."
              : "Tagged gallery stored inside the universe folder; the first asset is the cover."
        }
      />
    </Stack>
  );
}
