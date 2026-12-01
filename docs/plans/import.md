# SillyTavern card import

Open work for D-106. Owners: `server/src/universe/`, `server/src/character/`, `server/src/lorebooks/`, `server/src/library/`, and `webui/app/src/components/library/`.

- Accept PNG tEXt and JSON V2/V3 character cards and translate them into universe/scenario/greeting/lore shapes.
- Map name/description/personality to instructions, scenario to a scenario, first_mes to a greeting, mes_example to example prose, system_prompt/post_history_instructions to overrides, and world info to lorebook entries.
- Default generic instruction: "This is a chat between {{user}} and {{self}}." unless the card supplies an override.
- Needs a card parser (PNG chunks plus V2/V3 fields), a mapping contract, and a review/import UI over the existing universe importer.
- Trigger: a user supplies a SillyTavern card and wants it to run as a universe.
