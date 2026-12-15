// Secret detail editor (ui-collections-guided.md 6.2). A secret is write-only:
// the stored value is never requested or rendered, so an edit starts with an
// empty value field and Save stays disabled until a new value is entered. The
// drafts stays clean until that point, because the value is what makes the
// secret writable at all.
//
// The name is identity and read-only after create; a create keeps it editable
// and the server rejects a collision.

import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { Stack, Text, TextInput } from "@mantine/core";
import type { DraftController } from "../../../editor/draft-controller";
import { FormSection, asText, channelValue } from "./fields";
import type { SecretForm } from "./connection-payload";

export interface SecretEditorProps {
  draft: DraftController;
  channel: string;
  /** The stored identity, or null for a create form. */
  name: string | null;
  /** True while an API references the secret (a delete would 409). */
  inUse: boolean;
}

/**
 * The secret form. Name/account/value are held locally and only pushed into the
 * draft once a value is present, so the host footer's Save stays disabled while
 * there is nothing to write.
 */
export function SecretEditor({ draft, channel, name, inUse }: SecretEditorProps): ReactElement {
  const form = channelValue<SecretForm>(draft, channel) as SecretForm | undefined;
  const [secretName, setSecretName] = useState(asText(form?.name ?? name ?? ""));
  const [account, setAccount] = useState(asText(form?.account));
  const [value, setValue] = useState("");
  const status = draft.channelStatus(channel);
  const errors = draft.fieldErrors[channel] ?? {};

  // A save echo clears the value and a discard restores the baseline; both land
  // here as a clean channel, so the local inputs follow the draft again.
  useEffect(() => {
    if (status !== "clean" && status !== "saved") return;
    const current = channelValue<SecretForm>(draft, channel) as SecretForm | undefined;
    setAccount(asText(current?.account));
    setSecretName(asText(current?.name ?? name ?? ""));
    setValue("");
  }, [status, channel, name]);

  const push = (nextName: string, nextAccount: string, nextValue: string): void => {
    draft.setValue(
      channel,
      "",
      { name: nextName, account: nextAccount, value: nextValue } satisfies SecretForm,
    );
  };

  const changeAccount = (next: string): void => {
    setAccount(next);
    if (value !== "" || draft.form.isDirty(channel)) push(secretName, next, value);
  };

  const changeName = (next: string): void => {
    setSecretName(next);
    if (value !== "" || draft.form.isDirty(channel)) push(next, account, value);
  };

  const changeValue = (next: string): void => {
    setValue(next);
    push(secretName, account, next);
  };

  return (
    <Stack gap="md" data-ui-editor="secret">
      <FormSection
        title="Secret"
        description="A secret stores one provider key. The value is encrypted at rest and never returned by the server."
      >
        <TextInput
          label="Name"
          description="Label used by API rows (for example openai or work). It is not the account or the value."
          placeholder="e.g. openai"
          value={secretName}
          readOnly={name !== null}
          error={errors.name}
          onChange={(event) => changeName(event.currentTarget.value)}
          data-ui-field="name"
        />
        <TextInput
          label="Account (lowercase alphanumeric, optional)"
          description="Distinct labels force URLs with this account label into a separate connection pool."
          placeholder="e.g. work"
          value={account}
          error={errors.account}
          onChange={(event) => changeAccount(event.currentTarget.value)}
          data-ui-field="account"
        />
        <TextInput
          label="Value (write-only)"
          description="The API key or token. Entering a new value is the only way to change it."
          type="password"
          placeholder={name === null ? "secret value" : "new value"}
          value={value}
          error={errors.value}
          onChange={(event) => changeValue(event.currentTarget.value)}
          data-ui-field="value"
        />
        <Text size="xs" c="dimmed">
          The stored value is never returned by the server. Save is enabled once a new value is
          entered.
        </Text>
        {inUse ? (
          <Text size="xs" c="dimmed" data-ui-secret-in-use>
            An API references this secret, so the server refuses to delete it while it is in use.
          </Text>
        ) : null}
      </FormSection>
    </Stack>
  );
}

