// Defaults (ui-editor-shell.md 9.2.5, D-170 5.5): the page declaration only.
// Two channels, one Save: `defaults` is the leaf-scoped profile config channel
// (party behaviour, both generation prompt sets, new-chat roots, prompt
// grouping) and `guided` is the `/guided` route. The host owns the shell, the
// nav, the bounds, and the one action region; this module owns no layout.
//
// Every path is verified against the Go JSON tags: `party` decodes as
// `chat.PartySettingsPatch` (so `trigger_mode` is a real leaf even though the
// seeded `defaults.PartySeed` omits it), `party_generation` /
// `universe_generation` are `defaults.PartyGeneration` /
// `defaults.UniverseGeneration`, and `instruct_grouping` is
// `defaults.InstructGrouping`. `universe_generation.party.pacing` is an object
// (`{select, index}`), so only its `index` leaf is written; the option list is
// server-owned and read from `/profile/effective`.

import { Stack } from "@mantine/core";
import { ErrorBlock } from "../../panels/state-blocks";
import { createGuidedChannel } from "../channels/guided";
import { createConfigChannel } from "../channels/profile-config";
import type { SettingsPageDef } from "../page-kit";
import { GuidedScopeSection } from "../sections/guided-scope";
import { NewChatsSection } from "../sections/new-chats";
import { PartyDefaultsSection } from "../sections/party-defaults";
import { PromptGroupingSection } from "../sections/prompt-grouping";

/**
 * The page's whole write surface (A-18). Connection ids stay out: the party
 * connection roles belong to `connection-roles` (P4B's role picker), and a
 * `clear` here would make two pages own one value.
 */
export const DEFAULTS_PATHS = [
  "party.enabled",
  "party.party_response",
  "party.trigger_mode",
  "party.universe_response",
  "party.sort",
  "party.display",
  "party.chain_limit",
  "party_generation.single",
  "party_generation.single_sticky",
  "party_generation.group",
  "party_generation.group_sticky",
  "party_generation.post_instruct",
  "party_generation.post_instruct_piggyback",
  "universe_generation.user.header",
  "universe_generation.user.footer",
  "universe_generation.user.final_instruct",
  "universe_generation.party.pacing.index",
  "universe_generation.party.header",
  "universe_generation.party.footer",
  "universe_generation.party.post_instruct",
  "universe_generation.party.final_instruct",
  "characters",
  "promptbook",
  "instruct_grouping.instruct_system_header",
  "instruct_grouping.instruct_system_footer",
  "instruct_grouping.instruct_scenario_header",
  "instruct_grouping.instruct_scenario_footer",
  "instruct_grouping.instruct_static_header",
  "instruct_grouping.instruct_static_footer",
  "instruct_grouping.instruct_volatile_header",
  "instruct_grouping.instruct_volatile_footer",
] as const;

export const page: SettingsPageDef = {
  id: "defaults",
  title: "Defaults",
  channels: () => [
    createConfigChannel({ id: "defaults", paths: DEFAULTS_PATHS }),
    createGuidedChannel(),
  ],
  render(_ctx, draft) {
    const loadError = draft.loadError;
    if (loadError !== null) {
      return (
        <ErrorBlock
          title="Defaults unavailable"
          message={loadError.message}
          retry={() => {
            void draft.reload(loadError.channelId);
          }}
        />
      );
    }
    return (
      <Stack gap="xl" data-ui-page="defaults">
        <PartyDefaultsSection draft={draft} />
        <GuidedScopeSection draft={draft} />
        <NewChatsSection draft={draft} />
        <PromptGroupingSection draft={draft} />
      </Stack>
    );
  },
};
