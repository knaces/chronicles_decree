// Universe Characters tab (ui-collections-guided.md 6.7, Lit
// `universe-characters-tab.ts` + `state/universe-form.ts`). Folder cast CRUD:
// every write returns the whole card, which replaces the draft's `characters`
// and adopts the returned envelope token; the embedded sheet editor renders its
// sections as a segmented control (no second `[role="tablist"]`).

import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { Badge, Button, Group, Stack, Text } from "@mantine/core";
import {
  copyUniverseCharacter,
  createUniverseCharacter,
  deleteUniverseCharacter,
  getUniverse,
  importCharacter,
  updateUniverseCharacter,
} from "../../../../api/entities";
import type { Character, UniverseCard, UniverseCharacterCard } from "../../../../api/entities";
import { displayName } from "../../../../collections/identity";
import { confirm } from "../../../../shell/dialogs";
import { CharacterEditor } from "../../characters/editor";
import { blankCharacter, cardToEditorSheet, editorSheetToCard } from "../../characters/payload";
import { errorMessage } from "../payload";

/** Everything the folder cast tab needs from the card surface. */
export interface CharactersSectionProps {
  value: UniverseCard;
  /** The card is persisted (child routes need a canonical name). */
  existing: boolean;
  /** Template universes are read-only; copy the universe to edit its cast. */
  editable: boolean;
  canonName: string | null;
  tagOptions: readonly string[];
  onCardAdopted(card: UniverseCard): Promise<void> | void;
  onBusyChange(busy: boolean): void;
  onNotice(notice: { tone: "info" | "error"; message: string } | null): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Folder cast list plus the embedded sheet editor. */
export function CharactersSection({
  value,
  existing,
  editable,
  canonName,
  tagOptions,
  onCardAdopted,
  onBusyChange,
  onNotice,
}: CharactersSectionProps): ReactElement {
  const characters = value.characters ?? [];
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [sheet, setSheet] = useState<Character | null>(null);
  const [configText, setConfigText] = useState("{}");
  const [configError, setConfigError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (openKey === null || openKey === "new") return;
    setSheet((current) => {
      if (current === null) return current;
      if (characters.some((card) => card.key === openKey)) return current;
      return null;
    });
  }, [characters, openKey]);

  const openNew = (): void => {
    if (!editable) return;
    setOpenKey("new");
    setSheet(blankCharacter());
    setConfigText("{}");
    setConfigError(null);
  };

  const openCard = (card: UniverseCharacterCard): void => {
    if (!editable) return;
    setOpenKey(card.key);
    setSheet(cardToEditorSheet(card));
    setConfigText(JSON.stringify(card.config ?? {}, null, 2));
    setConfigError(null);
  };

  const close = (): void => {
    setOpenKey(null);
    setSheet(null);
    setConfigError(null);
  };

  const run = (task: () => Promise<void>): void => {
    setBusy(true);
    onBusyChange(true);
    onNotice(null);
    void (async () => {
      try {
        await task();
      } catch (error) {
        onNotice({ tone: "error", message: errorMessage(error) });
      } finally {
        setBusy(false);
        onBusyChange(false);
      }
    })();
  };

  const changeConfigText = (text: string): void => {
    setConfigText(text);
    try {
      const parsed: unknown = JSON.parse(text);
      if (!isRecord(parsed)) {
        setConfigError("config JSON must be an object");
        return;
      }
      setConfigError(null);
      setSheet((current) => (current ? { ...current, config: parsed } : current));
    } catch {
      setConfigError("config JSON is invalid");
    }
  };

  const saveCard = (): void => {
    if (!sheet || !canonName || !editable) return;
    if (configError) return;
    if (sheet.name.trim() === "") {
      onNotice({ tone: "error", message: "character name is required" });
      return;
    }
    const body = editorSheetToCard(sheet);
    const key = openKey;
    run(async () => {
      const res =
        key && key !== "new"
          ? await updateUniverseCharacter(canonName, key, body)
          : await createUniverseCharacter(canonName, body);
      await onCardAdopted(res.universe);
      setOpenKey(res.character.key);
      setSheet(cardToEditorSheet(res.character));
      setConfigText(JSON.stringify(res.character.config ?? {}, null, 2));
      setConfigError(null);
      onNotice({ tone: "info", message: `saved card ${displayName(res.character.name)}` });
    });
  };

  const duplicateCard = (card: UniverseCharacterCard): void => {
    if (!canonName || !editable) return;
    run(async () => {
      const res = await copyUniverseCharacter(canonName, card.key);
      await onCardAdopted(res.universe);
      onNotice({ tone: "info", message: `duplicated as ${displayName(res.character.name)}` });
    });
  };

  const removeCard = (card: UniverseCharacterCard): void => {
    if (!canonName || !editable) return;
    confirm({
      title: "Delete character card",
      body: `Delete "${displayName(card.name)}" from this universe folder? The card file is removed; library imports made from it stay.`,
      confirmLabel: "Delete",
      destructive: true,
      onConfirm: () => {
        run(async () => {
          await deleteUniverseCharacter(canonName, card.key);
          const refreshed = await getUniverse(canonName);
          await onCardAdopted(refreshed);
          if (openKey === card.key) close();
          onNotice({ tone: "info", message: `deleted ${displayName(card.name)}` });
        });
      },
    });
  };

  const importCard = (card: UniverseCharacterCard): void => {
    if (!canonName) return;
    run(async () => {
      const imported = await importCharacter(canonName, card.key);
      onNotice({ tone: "info", message: `imported ${displayName(imported.name)} into the library` });
    });
  };

  return (
    <Stack gap="sm">
      <Group gap="xs" wrap="nowrap">
        <Text size="sm" fw={600} style={{ flex: "1 1 auto" }}>
          Character cards
        </Text>
        <Badge size="xs" variant="light">
          {characters.length}
        </Badge>
        <Button
          size="compact-xs"
          variant="default"
          disabled={!editable || busy}
          onClick={openNew}
          data-ui-card-new
        >
          New card
        </Button>
      </Group>
      <Text size="xs" c="dimmed">
        {editable
          ? "Cast cards live in characters/<key>.json inside the universe folder; editing writes the file, so copy, export, and bundles carry it."
          : existing
            ? "Template universes are read-only; copy the universe to edit its cast."
            : "Save the universe first to author cards."}
      </Text>

      {characters.length === 0 ? (
        <Text size="xs" c="dimmed">
          No character cards in this universe folder.
        </Text>
      ) : (
        <Stack gap={4}>
          {characters.map((card) => (
            <Group
              key={card.key}
              gap="xs"
              wrap="nowrap"
              data-ui-card-row={card.key}
              style={{
                border:
                  openKey === card.key
                    ? "1px solid var(--ui-accent)"
                    : "1px solid var(--ui-border)",
                borderRadius: "var(--ui-radius-sm)",
                padding: "4px 6px",
              }}
            >
              <div style={{ flex: "1 1 auto", minWidth: 0 }}>
                <Text size="sm" truncate>
                  {displayName(card.name)}
                </Text>
                <Text size="xs" c="dimmed" truncate>
                  {card.key}
                  {card.note ? ` / ${card.note}` : ""}
                </Text>
              </div>
              {card.version ? (
                <Badge size="xs" variant="light">
                  v{card.version}
                </Badge>
              ) : null}
              {(card.tags ?? []).slice(0, 2).map((tag) => (
                <Badge key={tag} size="xs" variant="light">
                  {tag}
                </Badge>
              ))}
              {editable ? (
                <Button
                  size="compact-xs"
                  variant="subtle"
                  disabled={busy}
                  onClick={() => openCard(card)}
                >
                  Edit
                </Button>
              ) : null}
              {existing ? (
                <Button
                  size="compact-xs"
                  variant="subtle"
                  disabled={busy}
                  onClick={() => importCard(card)}
                >
                  Import
                </Button>
              ) : null}
              {editable ? (
                <>
                  <Button
                    size="compact-xs"
                    variant="subtle"
                    disabled={busy}
                    onClick={() => duplicateCard(card)}
                  >
                    Duplicate
                  </Button>
                  <Button
                    size="compact-xs"
                    variant="subtle"
                    color="red"
                    disabled={busy}
                    onClick={() => removeCard(card)}
                  >
                    Delete
                  </Button>
                </>
              ) : null}
            </Group>
          ))}
        </Stack>
      )}

      {sheet !== null && openKey !== null ? (
        <Stack
          gap="sm"
          data-ui-card-editor={openKey}
          style={{
            border: "1px solid var(--ui-border)",
            borderRadius: "var(--ui-radius-sm)",
            padding: "var(--ui-space-2)",
          }}
        >
          <Group gap="xs">
            <Text size="sm" fw={600} style={{ flex: "1 1 auto" }}>
              {openKey === "new" ? "New card" : `Edit card ${openKey}`}
            </Text>
            <Button size="compact-xs" variant="subtle" disabled={busy} onClick={close}>
              Close
            </Button>
            <Button
              size="compact-xs"
              disabled={busy || configError !== null}
              onClick={saveCard}
              data-ui-card-save
            >
              Save card
            </Button>
          </Group>
          <CharacterEditor
            key={openKey}
            value={sheet}
            existing={openKey !== "new"}
            embedded
            tagOptions={tagOptions}
            onChange={setSheet}
            configText={configText}
            configError={configError}
            onConfigTextChange={changeConfigText}
          />
        </Stack>
      ) : null}
    </Stack>
  );
}
