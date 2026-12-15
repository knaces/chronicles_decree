// Character editor (ui-collections-guided.md 6.7, Lit `character-editor.ts`).
// One body with four sections. The top-level library renders the one-level
// `SectionTabs` strip; the embedded card editor in a universe Characters tab
// renders a segmented control instead, so the universe editor keeps exactly one
// `[role="tablist"]`. No title and no `<h3>`: the shell/detail header owns it.

import { useState } from "react";
import type { ReactElement } from "react";
import { SegmentedControl } from "@mantine/core";
import type { Character } from "../../../api/entities";
import { SectionTabs } from "../../shared/section-tabs";
import type { SectionTab } from "../../shared/section-tabs";
import type { CharacterMarkers } from "./sections/markers";
import { CharacterGeneralSection } from "./sections/general";
import { CharacterContentSection } from "./sections/content";
import { CharacterExtraLoreSection } from "./sections/extra-lore";
import { CharacterAdvancedSection } from "./sections/advanced";

/** The four one-level character sections. */
export type CharacterSection = "general" | "content" | "extra" | "advanced";

const SECTIONS: SectionTab[] = [
  { id: "general", label: "General" },
  { id: "content", label: "Content" },
  { id: "extra", label: "Extra Lore" },
  { id: "advanced", label: "Advanced" },
];

/** Everything the shared sheet body needs from its host. */
export interface CharacterEditorProps {
  value: Character;
  existing: boolean;
  /** True inside the universe Characters tab: segmented, no tablist. */
  embedded?: boolean;
  tagOptions: readonly string[];
  onChange(next: Character): void;
  markers?: CharacterMarkers;
  gallery?: ReactElement | null;
  configText: string;
  configError: string | null;
  onConfigTextChange(text: string): void;
  initialTab?: CharacterSection;
}

/** One character sheet body, shared by the library and the embedded card editor. */
export function CharacterEditor({
  value,
  existing,
  embedded = false,
  tagOptions,
  onChange,
  markers,
  gallery,
  configText,
  configError,
  onConfigTextChange,
  initialTab,
}: CharacterEditorProps): ReactElement {
  const [section, setSection] = useState<CharacterSection>(
    initialTab ?? (existing && !embedded ? "content" : "general"),
  );

  const patch = (next: Partial<Character>): void => onChange({ ...value, ...next });

  return (
    <div
      data-ui-character-editor
      data-ui-character-embedded={embedded ? "true" : undefined}
      style={{ display: "grid", gap: "var(--ui-space-3)", minWidth: 0 }}
    >
      {embedded ? (
        <SegmentedControl
          size="xs"
          value={section}
          onChange={(next) => setSection(next as CharacterSection)}
          data={SECTIONS.map((entry) => ({ value: entry.id, label: entry.label }))}
          data-ui-character-sections
        />
      ) : (
        <SectionTabs
          sections={SECTIONS}
          active={section}
          onChange={(next) => setSection(next as CharacterSection)}
        />
      )}

      {section === "general" ? (
        <CharacterGeneralSection
          value={value}
          patch={patch}
          existing={existing}
          tagOptions={tagOptions}
          markers={markers}
          gallery={gallery}
        />
      ) : section === "content" ? (
        <CharacterContentSection value={value} patch={patch} markers={markers} />
      ) : section === "extra" ? (
        <CharacterExtraLoreSection value={value} patch={patch} />
      ) : (
        <CharacterAdvancedSection
          configText={configText}
          configError={configError}
          onConfigTextChange={onConfigTextChange}
        />
      )}
    </div>
  );
}
