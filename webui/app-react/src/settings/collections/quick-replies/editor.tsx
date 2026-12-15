// The quick-reply detail editor (ui-collections-guided.md 6.3). One form over the
// selected channel: name, shortcut, category, text. The name is immutable after
// create (X-8) and explains that Duplicate is the rename primitive; only the
// create row edits it. Every change goes through `draft.setValue`, so the form
// stays the one dirty source and this file writes nothing.

import type { ReactElement } from "react";
import { Stack, Text, Textarea, TextInput } from "@mantine/core";
import type { DraftController } from "../../../editor/draft-controller";
import type { QuickReplyDraft } from "./rows";

/** Props of the one quick-reply editor: the channel, its value, and create mode. */
export interface QuickReplyEditorProps {
  draft: DraftController;
  channelId: string;
  value: QuickReplyDraft | undefined;
  /** Create mode: the name is the one editable identity field. */
  creating: boolean;
}

/** The channel's field errors, keyed by the editor's own field names. */
function fieldErrors(draft: DraftController, channelId: string): Record<string, string> {
  return draft.fieldErrors[channelId] ?? {};
}

/** The four quick-reply fields over one channel; every change goes to the draft. */
export function QuickReplyEditor({
  draft,
  channelId,
  value,
  creating,
}: QuickReplyEditorProps): ReactElement {
  if (value === undefined) {
    return (
      <Text size="xs" c="dimmed" data-ui-qr-loading>
        Loading the quick reply...
      </Text>
    );
  }
  const errors = fieldErrors(draft, channelId);
  return (
    <Stack gap="sm" data-ui-qr-editor>
      <TextInput
        label="Name"
        placeholder="greet"
        data-ui-qr-field="name"
        value={value.name}
        disabled={!creating}
        description={
          creating
            ? "The name is identity; it cannot be changed later."
            : "Names cannot be changed. Use Duplicate to create a renamed copy."
        }
        error={errors.name}
        onChange={(event) => draft.setValue(channelId, "name", event.currentTarget.value)}
      />
      <TextInput
        label="Shortcut"
        placeholder="/hi"
        data-ui-qr-field="shortcut"
        value={value.shortcut}
        description="Optional. Auto-prefixed with /, no spaces, unique, and six tokens are reserved."
        error={errors.shortcut}
        onChange={(event) => draft.setValue(channelId, "shortcut", event.currentTarget.value)}
      />
      <TextInput
        label="Category"
        placeholder="social (optional)"
        data-ui-qr-field="category"
        value={value.category}
        onChange={(event) => draft.setValue(channelId, "category", event.currentTarget.value)}
      />
      <Textarea
        label="Text"
        placeholder="Text inserted into the composer. {{user}} and /image still resolve at send time."
        data-ui-qr-field="text"
        autosize
        minRows={4}
        value={value.text}
        error={errors.text}
        onChange={(event) => draft.setValue(channelId, "text", event.currentTarget.value)}
      />
    </Stack>
  );
}
