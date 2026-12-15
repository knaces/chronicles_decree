// Guided request log (ui-collections-guided.md 9.2). One column card list for
// the current step, in creation order, with the empty state and the session
// note. The log owns no request state: it renders the store's list and prunes
// the edit buffer entries whose request is gone.

import { useEffect } from "react";
import type { ReactElement } from "react";
import { Paper, Stack, Text } from "@mantine/core";
import { GuidedRequestCard, pruneGuidedResultEdits } from "./request-card";
import type { GuidedRequest } from "./types";

export interface GuidedRequestLogProps {
  sessionKey: string;
  requests: readonly GuidedRequest[];
  /** True when any step of the window holds a request (drives the note). */
  hasRequests: boolean;
}

/** The current step's requests: empty state, session note, one card each. */
export function GuidedRequestLog({
  sessionKey,
  requests,
  hasRequests,
}: GuidedRequestLogProps): ReactElement {
  const ids = requests.map((request) => request.id).join("|");

  useEffect(() => {
    pruneGuidedResultEdits(sessionKey, ids === "" ? [] : ids.split("|"));
  }, [sessionKey, ids]);

  return (
    <Stack gap="sm" style={{ minWidth: 0 }} data-guided-log={sessionKey}>
      {hasRequests ? (
        <Text size="xs" c="dimmed" data-guided-session-note>
          Requests live in this tab. A reload clears them.
        </Text>
      ) : null}
      {requests.length === 0 ? (
        <Paper withBorder p="md" radius="md" style={{ minWidth: 0 }} data-guided-log-empty>
          <Text size="sm" c="dimmed">
            No requests yet. Describe what you want and generate.
          </Text>
        </Paper>
      ) : (
        requests.map((request) => (
          <GuidedRequestCard key={request.id} sessionKey={sessionKey} request={request} />
        ))
      )}
    </Stack>
  );
}
