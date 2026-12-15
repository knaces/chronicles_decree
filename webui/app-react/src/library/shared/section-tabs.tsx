// One-level section strip (ui-collections-guided.md 5.7, 6.1). Exactly one
// Mantine `Tabs` list is the editor's strip: the surface switches body sections
// with it, and a General section that needs a Form/JSON switch uses the same
// component with `variant="segmented"` in place of a second strip. Two strips in
// one editor are structurally impossible here because this module renders one
// list and holds no state: `active` and `onChange` come from the surface.
//
// Mantine's `Tabs` variants are `default | outline | pills`, so `segmented` is a
// preset of this module (pills + a radius) rather than a fourth Mantine variant;
// the `data-ui-section-tabs` attribute names which preset rendered.

import type { ReactElement } from "react";
import { Tabs } from "@mantine/core";

/** `strip` is the body section switch; `segmented` is the Form/JSON switch. */
export type SectionTabsVariant = "strip" | "segmented";

export interface SectionTab {
  id: string;
  label: string;
}

export interface SectionTabsProps {
  sections: readonly SectionTab[];
  /** The active section id; the surface owns it. */
  active: string;
  onChange(id: string): void;
  variant?: SectionTabsVariant;
}

/** The one strip: one `[role="tablist"]`, one tab per section. */
export function SectionTabs({
  sections,
  active,
  onChange,
  variant = "strip",
}: SectionTabsProps): ReactElement | null {
  if (sections.length === 0) return null;
  const segmented = variant === "segmented";
  return (
    <Tabs
      value={active}
      onChange={(value) => {
        if (value !== null) onChange(value);
      }}
      variant={segmented ? "pills" : "default"}
      radius={segmented ? "sm" : undefined}
      data-ui-section-tabs={variant}
    >
      <Tabs.List style={{ flexWrap: "nowrap", overflowX: "auto" }}>
        {sections.map((section) => (
          <Tabs.Tab key={section.id} value={section.id}>
            {section.label}
          </Tabs.Tab>
        ))}
      </Tabs.List>
    </Tabs>
  );
}
