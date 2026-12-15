// Guided generation (ui-editor-shell.md 9.2.5, D-170 5.5). One scope at a time:
// the template and the output schema. Both are draft fields of the `guided`
// channel and Save stores them with one PUT per scope (a blank field means
// "inherit the seeded value"). "Reset to seeded" is a command, not a draft
// edit: it confirms when the channel is dirty, DELETEs the scope, then reloads
// the channel so the surface lands clean on the seeded guide. A non-blank
// schema must parse as JSON or the save is blocked with a field error.

import { useMemo, useState } from "react";
import type { ReactElement } from "react";
import { Button, Group, Select, Stack, Text, Textarea } from "@mantine/core";
import { modals } from "@mantine/modals";
import { apiJSON } from "../../api/http";
import type { DraftController } from "../../editor/draft-controller";
import type { GuidedGuides } from "../channels/guided";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Narrows the channel value; an unloaded channel is simply empty. */
function guidesOf(value: unknown): GuidedGuides {
  const guides: GuidedGuides = {};
  if (!isRecord(value)) return guides;
  for (const [kind, scope] of Object.entries(value)) {
    if (!isRecord(scope)) continue;
    guides[kind] = {
      template: typeof scope.template === "string" ? scope.template : "",
      schema: typeof scope.schema === "string" ? scope.schema : "",
    };
  }
  return guides;
}

function messageOf(error: unknown): string {
  return error instanceof Error && error.message !== "" ? error.message : "The reset failed.";
}

export interface GuidedScopeSectionProps {
  draft: DraftController;
}

export function GuidedScopeSection({ draft }: GuidedScopeSectionProps): ReactElement {
  const guides = useMemo(() => guidesOf(draft.values.guided), [draft.values.guided]);
  const kinds = Object.keys(guides);
  const [active, setActive] = useState("");
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  // A loaded map can arrive after the first render; fall back to its first key
  // so the editor is never bound to a scope that no longer exists.
  const kind = kinds.includes(active) ? active : (kinds[0] ?? "");
  const scope = kind === "" ? undefined : guides[kind];
  const template = scope?.template ?? "";
  const schema = scope?.schema ?? "";
  const schemaError = kind === "" ? undefined : draft.fieldErrors.guided?.[`${kind}.schema`];
  // A channel reload replaces every scope, so a dirty sibling scope is part of
  // the guard's blast radius too.
  const channelDirty = draft.dirtyChannels.includes("guided");

  const reset = async (target: string): Promise<void> => {
    setResetting(true);
    setResetError(null);
    try {
      await apiJSON<unknown>(`/guided/${encodeURIComponent(target)}`, { method: "DELETE" });
      await draft.reload("guided");
    } catch (failure) {
      setResetError(messageOf(failure));
    } finally {
      setResetting(false);
    }
  };

  const onReset = (): void => {
    if (kind === "" || resetting) return;
    const target = kind;
    if (!channelDirty) {
      void reset(target);
      return;
    }
    modals.openConfirmModal({
      title: "Reset guide",
      centered: true,
      children: (
        <Text size="sm">
          Restore the seeded {target} guide? Unsaved guide edits are discarded.
        </Text>
      ),
      labels: { confirm: "Reset", cancel: "Cancel" },
      confirmProps: { color: "red" },
      onConfirm: () => {
        void reset(target);
      },
    });
  };

  return (
    <Stack gap="sm" data-ui-section="guided">
      <Text fw={600}>Guided generation</Text>
      <Text size="xs" c="dimmed">
        The shipped files seed this profile copy; edit it here for your own use. The guided wizard
        preloads the profile copy and can also override it for one run without saving. A blank
        field inherits the seeded value; Reset restores the seeded guide.
      </Text>
      <Group gap="md" align="flex-end">
        <Select
          label="Scope"
          placeholder={kinds.length === 0 ? "Loading guides..." : "Choose a scope"}
          data={kinds.map((item) => ({ value: item, label: item }))}
          value={kind === "" ? null : kind}
          allowDeselect={false}
          disabled={kinds.length === 0}
          w={220}
          data-ui-guided-scope
          onChange={(value) => {
            if (value !== null) setActive(value);
          }}
        />
        <Button
          variant="default"
          disabled={kind === ""}
          loading={resetting}
          data-ui-guided-reset
          onClick={onReset}
        >
          Reset to seeded
        </Button>
      </Group>
      {resetError !== null ? (
        <Text size="xs" c="red" role="alert" data-ui-guided-reset-error>
          {resetError}
        </Text>
      ) : null}
      <div data-ui-guided-template>
        <Textarea
          label="Instruction template"
          value={template}
          autosize
          minRows={8}
          maxRows={24}
          spellCheck={false}
          disabled={kind === ""}
          onChange={(event) => {
            if (kind === "") return;
            draft.setValue("guided", `${kind}.template`, event.currentTarget.value);
          }}
        />
      </div>
      <div data-ui-guided-schema>
        <Textarea
          label="Output schema (injected as the scope's schema variable)"
          description="Non-blank schemas must be valid JSON; Save is blocked until they parse."
          value={schema}
          error={schemaError}
          autosize
          minRows={4}
          maxRows={16}
          spellCheck={false}
          disabled={kind === ""}
          onChange={(event) => {
            if (kind === "") return;
            draft.setValue("guided", `${kind}.schema`, event.currentTarget.value);
          }}
        />
      </div>
    </Stack>
  );
}
