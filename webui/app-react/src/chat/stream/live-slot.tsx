// One live attempt (ui-chat-stream.md 4.2, 6.2, 9 A2.2). A stage without a
// committed row either reserves its height (no text yet) or renders provisional
// message cards. Text growth is reported once per text change, never during
// render, so a pinned stream can follow without the root subscribing to text.

import { useEffect } from "react";
import type { CSSProperties, ReactElement } from "react";
import { Skeleton, Stack } from "@mantine/core";
import { MessageCard } from "./message-card";
import { parsePartyStream } from "./party-stream-parser";
import { PLACEHOLDER_RESERVED_HEIGHT } from "./project-stream";
import type { VariantControlProps } from "./variant-control";
import type { MenuAction } from "../../shell/menu";
import type { StageAnnotation } from "./types";

export interface LiveSlotProps {
  stage: StageAnnotation;
  text: string;
  memberName?: string | null;
  variants?: VariantControlProps | null;
  actions?: MenuAction[];
  onGrowth(): void;
  onText?(text: string): void;
}

// Exactly the A1 row-shell reserve, so the placeholder -> row swap is
// height-neutral (6.2).
const PLACEHOLDER_STYLE: CSSProperties = {
  height: PLACEHOLDER_RESERVED_HEIGHT,
  boxSizing: "border-box",
  minWidth: 0,
  display: "flex",
  flexDirection: "column",
  justifyContent: "center",
  gap: 6,
  padding: "0 var(--ui-space-2)",
  border: "1px solid var(--ui-border)",
  borderRadius: "var(--ui-radius-md)",
  background: "var(--ui-panel)",
};

export function LiveSlot({
  stage,
  text,
  memberName,
  variants,
  actions,
  onGrowth,
  onText,
}: LiveSlotProps): ReactElement {
  useEffect(() => {
    if (text !== "") onGrowth();
  }, [text, onGrowth]);

  useEffect(() => {
    onText?.(text);
  }, [text, onText]);

  if (text === "") {
    return (
      <div
        data-stream-placeholder
        data-stream-stage={stage.stage}
        aria-hidden
        style={PLACEHOLDER_STYLE}
      >
        <Skeleton height={10} width="70%" radius="sm" />
        <Skeleton height={10} width="90%" radius="sm" />
        <Skeleton height={10} width="55%" radius="sm" />
      </div>
    );
  }

  if (stage.stage === "party" && stage.member === null) {
    const { blocks } = parsePartyStream(text);
    return (
      <Stack gap="sm" data-stream-grouped-party>
        {blocks.map((block, index) => (
          <MessageCard
            key={`${block.character ?? "party"}:${index}`}
            row={null}
            text={block.text}
            stage="party"
            provisional
            memberName={block.character}
            actions={actions}
            live
            streaming
          />
        ))}
      </Stack>
    );
  }

  return (
    <MessageCard
      row={null}
      text={text}
      stage={stage.stage}
      provisional
      memberName={memberName}
      variants={variants}
      actions={actions}
      live
      streaming
    />
  );
}
