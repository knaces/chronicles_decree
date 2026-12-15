// Universe card editor (ui-collections-guided.md 6.7, Lit `universe-editor.ts`).
// One-level section strip (General, Lorebook, Images, Characters, Regex); the
// Form/JSON switch lives inside General as a segmented control. No wrapper bar,
// no second title, and no action region: the detail footer is the only save.

import { useState } from "react";
import type { ReactElement } from "react";
import { Alert, Stack, Text } from "@mantine/core";
import type { UniverseCard } from "../../../api/entities";
import type { DraftController } from "../../../editor/draft-controller";
import type { GuidedKind } from "../../../guided/types";
import { SectionTabs } from "../../shared/section-tabs";
import type { SectionTab } from "../../shared/section-tabs";
import type { CardJsonText } from "./payload";
import { GeneralSection } from "./sections/general";
import type { FormJsonMode } from "./sections/general";
import { LorebookSection } from "./sections/lorebook";
import { ImagesSection } from "./sections/images";
import { CharactersSection } from "./sections/characters";
import { RegexSection } from "./sections/regex";

/** The five one-level universe sections. */
export type UniverseSection = "general" | "lorebook" | "images" | "characters" | "regex";

/** One inline result line in the detail body (Test, child commands). */
export interface UniverseNotice {
  tone: "info" | "error";
  message: string;
}

/** Everything the universe editor needs from the surface. */
export interface UniverseEditorProps {
  value: UniverseCard;
  patch(patch: Partial<UniverseCard>): void;
  draft: DraftController;
  channelId: string;
  surfaceId: string;
  existing: boolean;
  canonName: string | null;
  editableChildren: boolean;
  created?: string;
  tagOptions: readonly string[];
  mode: FormJsonMode;
  jsonText: CardJsonText;
  jsonError: string | null;
  onModeChange(mode: FormJsonMode): void;
  onJsonTextChange(field: keyof CardJsonText, text: string): void;
  guidedAvailable: boolean;
  onLaunchGuided(kind: GuidedKind, scenarioIndex?: number): void;
  onCardAdopted(card: UniverseCard): Promise<void> | void;
  onBusyChange(busy: boolean): void;
  onNotice(notice: UniverseNotice | null): void;
}

/** The universe body: five sections, one level, draft-bound. */
export function UniverseEditor(props: UniverseEditorProps): ReactElement {
  const {
    value,
    patch,
    draft,
    channelId,
    surfaceId,
    existing,
    canonName,
    editableChildren,
    created,
    tagOptions,
    mode,
    jsonText,
    jsonError,
    onModeChange,
    onJsonTextChange,
    guidedAvailable,
    onLaunchGuided,
    onCardAdopted,
    onBusyChange,
    onNotice,
  } = props;

  const [section, setSection] = useState<UniverseSection>("general");

  const sections: SectionTab[] = [
    { id: "general", label: "General" },
    { id: "lorebook", label: "Lorebook" },
    { id: "images", label: existing ? "Images" : "Images (save first)" },
    { id: "characters", label: existing ? "Characters" : "Characters (save first)" },
    { id: "regex", label: "Regex" },
  ];

  const fieldMessages = Object.values(draft.fieldErrors[channelId] ?? {});

  return (
    <Stack gap="sm" data-ui-universe-editor>
      {fieldMessages.length > 0 ? (
        <Alert color="yellow" variant="light" title="Validation" data-ui-universe-invalid>
          <Text size="xs">{fieldMessages.join(" ")}</Text>
        </Alert>
      ) : null}

      <SectionTabs
        sections={sections}
        active={section}
        onChange={(next) => setSection(next as UniverseSection)}
      />

      {section === "general" ? (
        <GeneralSection
          value={value}
          patch={patch}
          draft={draft}
          channelId={channelId}
          surfaceId={surfaceId}
          existing={existing}
          {...(created === undefined ? {} : { created })}
          tagOptions={tagOptions}
          mode={mode}
          jsonText={jsonText}
          jsonError={jsonError}
          onModeChange={onModeChange}
          onJsonTextChange={onJsonTextChange}
          guidedAvailable={guidedAvailable}
          onLaunchGuided={onLaunchGuided}
        />
      ) : section === "lorebook" ? (
        <LorebookSection
          value={value}
          patch={patch}
          draft={draft}
          channelId={channelId}
          surfaceId={surfaceId}
        />
      ) : section === "images" ? (
        <ImagesSection
          value={value}
          canonName={canonName}
          editable={editableChildren}
          onAdopted={onCardAdopted}
          onBusyChange={onBusyChange}
          onNotice={onNotice}
        />
      ) : section === "characters" ? (
        <CharactersSection
          value={value}
          existing={existing}
          editable={editableChildren}
          canonName={canonName}
          tagOptions={tagOptions}
          onCardAdopted={onCardAdopted}
          onBusyChange={onBusyChange}
          onNotice={onNotice}
        />
      ) : (
        <RegexSection
          value={value.regex ?? {}}
          onChange={(next) => patch({ regex: next })}
          draft={draft}
          channelId={channelId}
          surfaceId={surfaceId}
        />
      )}
    </Stack>
  );
}
