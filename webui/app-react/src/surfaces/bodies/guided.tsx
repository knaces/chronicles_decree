// The `guided` surface body (ui-integration-remediation R3.1). The app-level
// window layer renders this module with only `{windowKey, kind}`; the launcher
// (`guided/open.ts`) retains the request by key because `guided:<kind>:<entity>`
// cannot carry the host surface id. A popout document with no live launcher
// record renders the state-kit empty block instead of throwing or redirecting,
// and Close always goes back through the manager that owns the open set.
//
// The lazy edge is the registry's: `surfaces/index.ts` loads this module
// dynamically, so its static import of `guided/window` never lands in the main
// bundle.

import { useSyncExternalStore } from "react";
import type { ReactElement } from "react";
import { IconSparkles } from "@tabler/icons-react";
import {
  closeGuided,
  guidedRequestFor,
  subscribeGuidedRequests,
} from "../../guided/open";
import { GuidedWindow } from "../../guided/window";
import { EmptyStateBlock } from "../../panels/state-blocks";
import type { SurfaceProps } from "../types";

export default function GuidedSurfaceBody({ windowKey }: SurfaceProps): ReactElement {
  const request = useSyncExternalStore(subscribeGuidedRequests, () =>
    guidedRequestFor(windowKey),
  );

  if (request === undefined) {
    return (
      <div data-ui-surface="guided-window" style={{ padding: "var(--ui-space-3)" }}>
        <EmptyStateBlock
          icon={<IconSparkles size={24} />}
          title="Host changed; reopen from the editor"
          description="This window has no live draft to receive the generation."
        />
      </div>
    );
  }

  return (
    <GuidedWindow
      request={request}
      onClose={() => {
        closeGuided(windowKey);
      }}
    />
  );
}
