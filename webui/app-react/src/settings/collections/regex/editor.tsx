// The regex detail body (ui-collections-guided.md 6.4). One rule per draft: the
// enabled switch, the section copy, and the field form. Every control writes
// through `draft.setValue("rule.<field>")`, so the row switch, the detail switch,
// and the form are the same draft and the same Save.

import type { ReactElement } from "react";
import { Alert, Stack, Switch, Text } from "@mantine/core";
import { IconInfoCircle } from "@tabler/icons-react";
import type { DraftController } from "../../../editor/draft-controller";
import { RegexRuleForm } from "./rule-form";
import type { RegexRuleValue } from "./rules";
import { sideLabel } from "./rows";

/** Props of the one rule body: the channel, its rule value, and its field errors. */
export interface RegexRuleEditorProps {
  draft: DraftController;
  channelId: string;
  value: RegexRuleValue | undefined;
}

/** The rule body: the enabled switch, the section copy, and the field form. */
export function RegexRuleEditor({
  draft,
  channelId,
  value,
}: RegexRuleEditorProps): ReactElement {
  if (value === undefined) {
    return (
      <Text size="xs" c="dimmed" data-ui-rx-loading>
        Loading the rule...
      </Text>
    );
  }
  const errors = draft.fieldErrors[channelId] ?? {};
  const enabled = value.rule.enabled !== false;
  return (
    <Stack gap="sm" data-ui-rx-editor>
      <Switch
        label="Enabled"
        checked={enabled}
        data-ui-rx-field="enabled"
        onChange={(event) => draft.setValue(channelId, "rule.enabled", event.currentTarget.checked)}
      />
      <Alert
        color={value.side === "from_provider" ? "red" : "blue"}
        variant="light"
        icon={<IconInfoCircle size={16} />}
        data-ui-rx-section={value.side}
      >
        <Text size="xs">
          {value.side === "from_provider"
            ? `${sideLabel(value.side)}: rewrites the generated message before it is saved.`
            : `${sideLabel(value.side)}: patches the request on its way out; nothing is stored.`}
        </Text>
      </Alert>
      <RegexRuleForm draft={draft} channelId={channelId} value={value} errors={errors} />
    </Stack>
  );
}
