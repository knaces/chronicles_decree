// Context budget meter (ui-remaining-surfaces.md 13 P5.4b row 9, 9.8). Read-only
// projection of `scroll.BudgetReport` (budget.go:44) plus the payload envelope
// (`total_tokens` / `max_window`). The planner's numbers are displayed, never
// recomputed: payload.go:114 requires the UI to read this snapshot.
//
// `budget.at` is the AT bucket total in tokens (budget.go:58), not a time, so it
// renders as a targets row and never as a stamp. Absent `budget` is a plain
// "No budget report" line, not an error, because the envelope still counts.

import type { ReactElement, ReactNode } from "react";
import { Text } from "@mantine/core";
import type { BudgetReport } from "../../chat/data/wire";

/** The one count formatter for the context surface (the inspector shares it). */
export function formatTokenCount(value?: number): string {
  return (value ?? 0).toLocaleString();
}

const ROOT_STYLE = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--ui-space-2)",
  minWidth: 0,
} as const;

const HEADLINE_STYLE = { fontWeight: 600 } as const;

const GROUPS_STYLE = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
  gap: "var(--ui-space-2)",
  minWidth: 0,
} as const;

const GROUP_STYLE = {
  border: "1px solid var(--ui-border)",
  borderRadius: "var(--ui-radius-sm, 4px)",
  padding: "4px 6px",
  minWidth: 0,
} as const;

const GROUP_TITLE_STYLE = {
  display: "block",
  color: "var(--ui-muted)",
  fontSize: "var(--ui-font-hint)",
  textTransform: "uppercase",
  letterSpacing: "0.04em",
} as const;

const ROW_STYLE = {
  display: "flex",
  justifyContent: "space-between",
  gap: "var(--ui-space-2)",
  minWidth: 0,
} as const;

const WARNINGS_STYLE = {
  margin: 0,
  paddingLeft: "1.25em",
  color: "var(--ui-text)",
} as const;

function MeterRow({
  group,
  name,
  value,
}: {
  group: string;
  name: string;
  value: number;
}): ReactElement {
  return (
    <div data-ui-context-budget-row={`${group}:${name}`} style={ROW_STYLE}>
      <span>{name}</span>
      <span data-ui-context-budget-value={value}>{formatTokenCount(value)}</span>
    </div>
  );
}

function MeterGroup({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}): ReactElement {
  return (
    <div data-ui-context-budget-group={id} style={GROUP_STYLE}>
      <span style={GROUP_TITLE_STYLE}>{title}</span>
      {children}
    </div>
  );
}

export interface BudgetMeterProps {
  totalTokens: number;
  maxWindow: number;
  /** The planner snapshot; absent when the engine returned no report. */
  budget?: BudgetReport;
}

export function BudgetMeter({ totalTokens, maxWindow, budget }: BudgetMeterProps): ReactElement {
  const headline = (
    <div data-ui-context-budget-total={totalTokens} style={HEADLINE_STYLE}>
      {`${formatTokenCount(totalTokens)} / ${formatTokenCount(maxWindow)} tokens`}
    </div>
  );
  if (budget === undefined) {
    return (
      <div data-ui-context-budget="absent" style={ROOT_STYLE}>
        {headline}
        <Text size="sm" c="dimmed" data-ui-context-budget-missing="true">
          No budget report
        </Text>
      </div>
    );
  }

  const { hard, targets, used } = budget;
  return (
    <div data-ui-context-budget="report" style={ROOT_STYLE}>
      {headline}
      <div data-ui-context-budget-mode="true">
        {`mode ${budget.mode} / compression ${budget.compression ?? "-"} / preset ${
          budget.preset ?? "-"
        }`}
      </div>
      <div style={GROUPS_STYLE}>
        <MeterGroup id="used" title="used">
          <MeterRow group="used" name="verbatim" value={used.verbatim} />
          <MeterRow group="used" name="compression" value={used.compression} />
          <MeterRow group="used" name="summary" value={used.summary} />
          <MeterRow group="used" name="appends" value={used.appends} />
          <MeterRow group="used" name="transient_lore" value={used.transient_lore} />
        </MeterGroup>
        <MeterGroup id="targets" title="targets">
          <MeterRow group="targets" name="reserved" value={targets.reserved} />
          <MeterRow group="targets" name="verbatim" value={targets.verbatim} />
          <MeterRow group="targets" name="compression" value={targets.compression} />
          <MeterRow group="targets" name="summary" value={targets.summary} />
          <MeterRow group="targets" name="at" value={budget.at} />
        </MeterGroup>
        <MeterGroup id="hard" title="hard">
          <MeterRow group="hard" name="instruct" value={hard.instruct} />
          <MeterRow group="hard" name="current_turn" value={hard.current_turn} />
          <MeterRow group="hard" name="recent" value={hard.recent} />
          <MeterRow group="hard" name="lore" value={hard.lore} />
          {hard.lore_baked === undefined ? null : (
            <MeterRow group="hard" name="lore_baked" value={hard.lore_baked} />
          )}
          {hard.lore_transient === undefined ? null : (
            <MeterRow group="hard" name="lore_transient" value={hard.lore_transient} />
          )}
        </MeterGroup>
      </div>
      <div data-ui-context-budget-summary={budget.summary_on ? "on" : "off"}>
        {`summary ${budget.summary_on ? "on" : "off"}`}
      </div>
      {budget.hard_error === undefined || budget.hard_error === "" ? null : (
        <Text size="sm" c="red" data-ui-context-budget-hard-error="true">
          {budget.hard_error}
        </Text>
      )}
      {budget.warnings === undefined || budget.warnings.length === 0 ? null : (
        <ul data-ui-context-budget-warnings="true" style={WARNINGS_STYLE}>
          {budget.warnings.map((warning, index) => (
            <li key={`${index}:${warning}`} data-ui-context-budget-warning={warning}>
              {warning}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
