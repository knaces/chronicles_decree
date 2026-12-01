# Prompting scopes, payloads, and view transforms

Open work for D-112, D-127, and D-135. Owners: `server/src/scroll/`, `server/src/promptbook/`, `server/src/chat/`, and `webui/app/src/components/chat/`.

## D-112 - view pipeline macros/regex

- Apply live macros and response regex to rendered history text (display-only) so the view matches the transformed prompt.
- Build on the existing rich-text formatting; no storage or submission change.
- Macros stay live at prompt assembly; this is a renderer change, not a second prompt pipeline.

## D-127 - instruction scoping

- Generalize the D-126 surface scope (`user`/`party`/`universe`) into one shared instruction-scope contract for every instruction source: card instruction sets, scenario instruction/post, promptbook, and possibly lore.
- Any source can target a generation surface without a parallel mechanism.
- D-126 covers promptbook only; a second real consumer justifies the shared scope type and filter seam.
- Touches the Scroll contributor contract, card editors, promptbook, and payload partitioning.

## D-135 - engine-built short-payload shapes

- Party-short, universe-reaction, and image-textgen prompts are assembled outside the Scroll engine from its blocks, so an identity cache entry's `prefixHash` and response id describe a payload that is not what is sent.
- Give each shape an engine-rendered payload profile: own blocks, token accounting, and prefix hash.
- Until then, specialized calls deliberately store no id.
- Structural: touches reaction planners, the Scroll payload contract, and the cache key; low payoff while specialized prompts change nearly every turn.
