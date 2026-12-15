// Global queue (ui-editor-shell.md 9.2.5, D-170 5.1). The profile-level job
// queue caps and the adaptive throttling policy, one leaf-scoped draft
// (`generation.*`) under the verified `defaults.AdaptiveSeed` JSON tags
// (`server/src/defaults/seed_types.go`, read by `chat/jobs_config.go`).
//
// Every number is a positive integer. The adaptive numbers stay loaded and are
// still written by any save while the switch is off (the worker ignores them
// but keeps them for the next enable), so they render disabled with the reason
// inline instead of being cleared: a disabled control is not an absent value.

import type { ReactElement } from "react";
import { NumberInput, SimpleGrid, Stack, Switch, Text } from "@mantine/core";
import type { DraftChannel, DraftController } from "../../editor/draft-controller";
import { ErrorBlock } from "../../panels/state-blocks";
import { createConfigChannel, readConfigPath } from "../channels/profile-config";
import type { SettingsPageDef } from "../page-kit";

/** The ten profile leaves this page owns (A-18). */
export const QUEUE_PATHS = [
  "generation.global_queue_max",
  "generation.per_chat_queue_max",
  "generation.adaptive.enabled",
  "generation.adaptive.min_concurrency",
  "generation.adaptive.pool_max",
  "generation.adaptive.increment_timer_secs",
  "generation.adaptive.initial_cooldown_secs",
  "generation.adaptive.max_cooldown_secs",
  "generation.adaptive.max_retry_wait_secs",
  "generation.adaptive.max_attempts",
] as const;

const ADAPTIVE_NUMBERS = [
  {
    field: "adaptive.min_concurrency",
    label: "Minimum concurrency",
    description: "Floor for the adaptive concurrency cap.",
  },
  {
    field: "adaptive.pool_max",
    label: "Pool max",
    description: "Ceiling for the adaptive pool, further clamped by the matching connection caps.",
  },
  {
    field: "adaptive.increment_timer_secs",
    label: "Increment timer (s)",
    description: "Seconds between successful-request cap increments.",
  },
  {
    field: "adaptive.initial_cooldown_secs",
    label: "Initial cooldown (s)",
    description: "Backoff before the first retry after a retryable failure.",
  },
  {
    field: "adaptive.max_cooldown_secs",
    label: "Max cooldown (s)",
    description: "Upper bound of the exponential retry backoff.",
  },
  {
    field: "adaptive.max_retry_wait_secs",
    label: "Max retry wait (s)",
    description: "Cap on any single retry wait.",
  },
  {
    field: "adaptive.max_attempts",
    label: "Max attempts",
    description: "How many attempts a generation makes before failing.",
  },
] as const;

function numberValue(value: unknown): number | string {
  return typeof value === "number" && Number.isFinite(value) ? value : "";
}

function isPositiveInteger(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

function validateQueue(next: Record<string, unknown>): Record<string, string> | null {
  const errors: Record<string, string> = {};
  for (const path of [
    "global_queue_max",
    "per_chat_queue_max",
    "adaptive.min_concurrency",
    "adaptive.pool_max",
    "adaptive.increment_timer_secs",
    "adaptive.initial_cooldown_secs",
    "adaptive.max_cooldown_secs",
    "adaptive.max_retry_wait_secs",
    "adaptive.max_attempts",
  ]) {
    const value = readConfigPath(next, path);
    if (value !== undefined && !isPositiveInteger(value)) {
      errors[path] = "Use a whole number of at least 1.";
    }
  }
  const enabled = readConfigPath(next, "adaptive.enabled");
  if (enabled !== undefined && typeof enabled !== "boolean") {
    errors["adaptive.enabled"] = "Adaptive throttling is either on or off.";
  }
  return Object.keys(errors).length > 0 ? errors : null;
}

interface NumberFieldProps {
  draft: DraftController;
  path: string;
  label: string;
  description: string;
  disabled: boolean;
}

function NumberField({
  draft,
  path,
  label,
  description,
  disabled,
}: NumberFieldProps): ReactElement {
  const errors = draft.fieldErrors.queue ?? {};
  return (
    <div data-ui-queue-field={path}>
      <NumberInput
        label={label}
        description={description}
        min={1}
        allowDecimal={false}
        allowNegative={false}
        clampBehavior="strict"
        disabled={disabled}
        value={numberValue(readConfigPath(draft.values.queue, path))}
        error={errors[path]}
        onChange={(next) => {
          if (typeof next === "number") draft.setValue("queue", path, next);
        }}
      />
    </div>
  );
}

export const page: SettingsPageDef = {
  id: "queue",
  title: "Global queue",
  channels: (): DraftChannel<unknown>[] => [
    createConfigChannel({ id: "queue", paths: QUEUE_PATHS, validate: validateQueue }),
  ],
  render(_ctx, draft: DraftController): ReactElement {
    const loadError = draft.loadError;
    if (loadError !== null) {
      return (
        <ErrorBlock
          title="Queue settings unavailable"
          message={loadError.message}
          retry={() => {
            void draft.reload(loadError.channelId);
          }}
        />
      );
    }
    const adaptiveOn = readConfigPath(draft.values.queue, "adaptive.enabled") === true;
    return (
      <Stack gap="xl" data-ui-page="queue">
        <Stack gap="sm" data-ui-section="queue-caps">
          <div>
            <Text fw={600} size="sm">
              Queue
            </Text>
            <Text size="xs" c="dimmed">
              How many generation jobs may wait before the app refuses a new one.
            </Text>
          </div>
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
            <NumberField
              draft={draft}
              path="global_queue_max"
              label="Global pending max"
              description="Queued generation jobs allowed across the whole app."
              disabled={false}
            />
            <NumberField
              draft={draft}
              path="per_chat_queue_max"
              label="Per-chat pending max"
              description="Queued generation jobs allowed for one chat."
              disabled={false}
            />
          </SimpleGrid>
        </Stack>

        <Stack gap="sm" data-ui-section="adaptive">
          <div>
            <Text fw={600} size="sm">
              Adaptive throttling
            </Text>
            <Text size="xs" c="dimmed">
              The cap starts at the pool ceiling, drops on provider denials, and rises one step
              after a successful request and the timer.
            </Text>
          </div>
          <Switch
            label="Enabled"
            checked={adaptiveOn}
            data-ui-queue-field="adaptive.enabled"
            onChange={(event) => draft.setValue("queue", "adaptive.enabled", event.currentTarget.checked)}
          />
          {adaptiveOn ? null : (
            <Text size="xs" c="dimmed" data-ui-adaptive-reason>
              Adaptive throttling is off. These values are kept as they are and still saved with the
              page, so enabling it later restores them.
            </Text>
          )}
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
            {ADAPTIVE_NUMBERS.map((entry) => (
              <NumberField
                key={entry.field}
                draft={draft}
                path={entry.field}
                label={entry.label}
                description={entry.description}
                disabled={!adaptiveOn}
              />
            ))}
          </SimpleGrid>
        </Stack>
      </Stack>
    );
  },
};
