// The turn notice (ui-chat-stream.md 8, 9 Phase B2): the terminal job state of
// the current reply attempt, rendered above the boundary it belongs to. It is
// derived state only (`reply-job.ts` phase): no badge, no marker, no stored
// notice, and dismissing the job card never removes it.
//
// Error keeps the state kit's request-id + copy affordance and adds the repair
// menu; cancelled is neutral and states that the kept reply is still usable.

import type { ReactElement } from "react";
import { Alert, Button, Group, Menu, Text } from "@mantine/core";
import { IconInfoCircle } from "@tabler/icons-react";
import { ErrorBlock } from "../../panels/state-blocks";
import { renderMenuItems } from "../../shell/menu";
import type { MenuAction } from "../../shell/menu";

export interface TurnNoticeProps {
  kind: "error" | "cancelled";
  /** Server job error; the fallback names the outcome, not the transport. */
  message?: string;
  requestId?: string;
  /** Recovery entries; an empty list renders no menu. */
  repair?: MenuAction[];
}

const ERROR_FALLBACK = "The generation failed before it produced a reply.";
const CANCELLED_MESSAGE = "The reply was kept as written. You can regenerate or delete it.";

const ROOT_STYLE = { minWidth: 0 };

function RepairMenu({ repair }: { repair: MenuAction[] }): ReactElement {
  return (
    <Group justify="flex-end">
      <Menu withinPortal position="bottom-end" shadow="md">
        <Menu.Target>
          <Button size="compact-sm" variant="light" color="red" data-ui-action="repair">
            Repair
          </Button>
        </Menu.Target>
        <Menu.Dropdown>{renderMenuItems(repair, null)}</Menu.Dropdown>
      </Menu>
    </Group>
  );
}

export function TurnNotice({
  kind,
  message,
  requestId,
  repair = [],
}: TurnNoticeProps): ReactElement {
  if (kind === "cancelled") {
    return (
      <div
        data-ui-surface="chat-turn-notice"
        data-turn-notice="cancelled"
        style={ROOT_STYLE}
      >
        <Alert
          color="gray"
          variant="light"
          title="Generation stopped"
          icon={<IconInfoCircle size={18} />}
        >
          <Text size="sm">{CANCELLED_MESSAGE}</Text>
        </Alert>
      </div>
    );
  }

  return (
    <div data-ui-surface="chat-turn-notice" data-ui-state="error" style={ROOT_STYLE}>
      <ErrorBlock
        title="Generation failed"
        message={message !== undefined && message !== "" ? message : ERROR_FALLBACK}
        requestId={requestId}
        minHeight={0}
      >
        {repair.length > 0 ? <RepairMenu repair={repair} /> : null}
      </ErrorBlock>
    </div>
  );
}
