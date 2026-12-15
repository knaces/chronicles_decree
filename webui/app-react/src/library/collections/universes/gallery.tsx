// Tagged entity gallery child commands (ui-collections-guided.md 6.7). Present
// only: the surface/editor owns the API calls and adopts the returned card or
// character token; this component renders the asset rows and the upload input.
// Shared by the universe Images tab and the character General sheet.

import { useEffect, useRef, useState } from "react";
import type { ReactElement } from "react";
import { ActionIcon, Button, Group, Stack, TagsInput, Text, TextInput } from "@mantine/core";
import { IconPhoto, IconStar, IconTrash, IconUpload } from "@tabler/icons-react";
import type { ImageAsset } from "../../../api/entities";

/** The four gallery child commands the owning surface supplies. */
export interface GalleryHandlers {
  upload(file: File, tags: string[], note: string): Promise<void>;
  update(file: string, tags: string[], note: string): Promise<void>;
  remove(file: string): Promise<void>;
  primary(file: string): Promise<void>;
}

/** One tagged gallery node; the parent owns the API and token adoption. */
export interface GalleryProps {
  images: readonly ImageAsset[];
  url(file: string): string;
  handlers: GalleryHandlers | null;
  /** Shown instead of the controls while the entity is not persisted. */
  disabledReason?: string;
  busy?: boolean;
}

interface GalleryRowProps {
  image: ImageAsset;
  src: string;
  handlers: GalleryHandlers | null;
  busy: boolean;
}

function GalleryRow({ image, src, handlers, busy }: GalleryRowProps): ReactElement {
  const [tags, setTags] = useState<string[]>([...(image.tags ?? [])]);
  const [note, setNote] = useState(image.note ?? "");

  useEffect(() => {
    setTags([...(image.tags ?? [])]);
    setNote(image.note ?? "");
  }, [image]);

  const commit = (): void => {
    if (!handlers) return;
    void handlers.update(image.file, tags, note);
  };

  return (
    <div
      data-ui-gallery-row={image.file}
      style={{
        display: "grid",
        gridTemplateColumns: "96px minmax(0, 1fr) auto",
        gap: "var(--ui-space-2)",
        alignItems: "start",
        padding: "var(--ui-space-1) 0",
        borderBottom: "1px solid var(--ui-border)",
      }}
    >
      <div
        style={{
          width: 96,
          height: 96,
          borderRadius: "var(--ui-radius-sm)",
          border: "1px solid var(--ui-border)",
          overflow: "hidden",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "var(--ui-surface)",
        }}
      >
        {src ? (
          <img
            src={src}
            alt={image.file}
            style={{ width: "100%", height: "100%", objectFit: "cover" }}
          />
        ) : (
          <IconPhoto size={24} aria-hidden />
        )}
      </div>
      <Stack gap={4} style={{ minWidth: 0 }}>
        <Text size="xs" c="dimmed" truncate>
          {image.file}
        </Text>
        <TagsInput
          size="xs"
          label="tags"
          value={tags}
          disabled={!handlers || busy}
          onChange={setTags}
          onBlur={commit}
          placeholder="scene, state:night, expression:happy"
        />
        <TextInput
          size="xs"
          label="note"
          value={note}
          disabled={!handlers || busy}
          onChange={(event) => setNote(event.currentTarget.value)}
          onBlur={commit}
        />
      </Stack>
      <Group gap={4} wrap="nowrap">
        <ActionIcon
          aria-label={`Set ${image.file} as primary`}
          variant="subtle"
          size="sm"
          disabled={!handlers || busy}
          onClick={() => handlers && void handlers.primary(image.file)}
        >
          <IconStar size={14} aria-hidden />
        </ActionIcon>
        <ActionIcon
          aria-label={`Remove ${image.file}`}
          variant="subtle"
          color="red"
          size="sm"
          disabled={!handlers || busy}
          onClick={() => handlers && void handlers.remove(image.file)}
        >
          <IconTrash size={14} aria-hidden />
        </ActionIcon>
      </Group>
    </div>
  );
}

/** One tagged gallery: first asset is the default cover/avatar. */
export function Gallery({
  images,
  url,
  handlers,
  disabledReason,
  busy = false,
}: GalleryProps): ReactElement {
  const fileRef = useRef<HTMLInputElement | null>(null);

  const upload = (file: File | undefined): void => {
    if (!file || !handlers) return;
    void handlers.upload(file, [], "");
    if (fileRef.current) fileRef.current.value = "";
  };

  return (
    <Stack gap="xs" data-ui-gallery>
      <Group gap="xs" wrap="wrap">
        <Text size="xs" c="dimmed" style={{ flex: "1 1 auto" }}>
          {disabledReason ?? "Tagged gallery. The first asset is the default cover."}
        </Text>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          hidden
          data-ui-gallery-file
          onChange={(event) => upload(event.currentTarget.files?.[0])}
        />
        <Button
          size="compact-xs"
          variant="default"
          leftSection={<IconUpload size={14} aria-hidden />}
          disabled={!handlers || busy}
          onClick={() => fileRef.current?.click()}
          data-ui-gallery-upload
        >
          Upload
        </Button>
      </Group>
      {images.length === 0 ? (
        <Text size="xs" c="dimmed">
          No images yet.
        </Text>
      ) : (
        images.map((image) => (
          <GalleryRow
            key={image.file}
            image={image}
            src={url(image.file)}
            handlers={handlers}
            busy={busy}
          />
        ))
      )}
    </Stack>
  );
}
