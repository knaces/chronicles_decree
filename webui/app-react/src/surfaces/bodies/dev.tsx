// Placeholder body for the dev-only `dev` surface (ui-integration-remediation
// R1.1). The kitchen sink registers the kind and keeps its own fixture bodies
// in `dev/kitchen-sink.tsx`; this module exists so the def's `load` is a real
// module rather than a stub, and R3 replaces it when the fixtures move here.

import type { ReactElement } from "react";
import { IconFlask } from "@tabler/icons-react";
import { EmptyStateBlock } from "../../panels/state-blocks";

export default function DevSurfaceBody(): ReactElement {
  return (
    <div data-ui-surface="dev-window" style={{ padding: "var(--ui-space-3)" }}>
      <EmptyStateBlock
        icon={<IconFlask size={20} />}
        title="Kitchen sink surface"
        description="Dev-only surface. The fixture bodies live in dev/kitchen-sink.tsx."
      />
    </div>
  );
}
