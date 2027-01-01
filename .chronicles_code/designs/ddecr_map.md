---
id: ddecr_map
kind: design
---
# Map of the app: which folder owns what, and where it is designed

Chronicles Decree is a local-first LLM narrative chat app: a Go server (`server/`), a browser interface (`ui/nuxtui/`) and an optional compression companion (`companion/`). Purpose and decisions come first: a design says what an area is for, who owns each concern, what is guaranteed and how it fails. Where code and design disagree, settle the design first; never bend it to the code without the user's say.

refs: ddecr_principles, ddecr_architecture

## Prompt: what a request holds, budgets, lore, caching (`server/internal/scroll/`, `lore/`, `cachekeep/`) <!-- id: ddecr_map.1 -->

refs: ddecr_prompting

## Chat: turns, replies, generation queue, streams, commands (`server/internal/chat/`, `generation/`, `commands/`) <!-- id: ddecr_map.2 -->

refs: cdecr_stream, ddecr_chat

## Party, chat styles and character parts (`server/internal/party/`, `cardparts/`) <!-- id: ddecr_map.3 -->

refs: ddecr_party

## Cards, libraries, sharing and guided creation (`server/internal/universe/`, `character/`, `sharing/`, `guided/`) <!-- id: ddecr_map.4 -->

Card extensions (tracked data, `server/internal/extensions/`) still have their design as a document: [extensions](../../server/docs/extensions.md).

refs: ddecr_library, server/docs/card-format.md, server/docs/card-pictures.md

## Providers, connections, models and usage (`server/internal/api/`, `provider/`, `catalog/`, `usage/`) <!-- id: ddecr_map.5 -->

refs: ddecr_providers

## Pictures, music and speech (`server/internal/images/`, `media/`, `music/`, `speech/`) <!-- id: ddecr_map.6 -->

refs: ddecr_media

## Storage, configuration and seeding (`server/internal/storage/`, `space/`, `config/`, `seed/`, `uistate/`) <!-- id: ddecr_map.7 -->

refs: cdecr_ui-api, ddecr_storage

## Accounts, security, hosting and reports (`server/internal/auth/`, `httpapi/`, `statichost/`) <!-- id: ddecr_map.8 -->

refs: ddecr_access

## Compression companion (`companion/`) <!-- id: ddecr_map.9 -->

refs: cdecr_companion, ddecr_companion, companion/docs/setup.md, companion/docs/operations.md

## Interface (`ui/nuxtui/`) <!-- id: ddecr_map.10 -->

refs: ddecr_uishell, ddecr_uibehaviour, ddecr_uiinternals, ui/nuxtui/docs/nuxtui.md, ui/nuxtui/docs/nuxtui-i-z.md, docs/own-ui.md

## Checking work <!-- id: ddecr_map.11 -->

Types and vet, then scoped unit and API tests, then one browser smoke run. No broad end-to-end loops: [verification](../../docs/verification.md).

refs: docs/verification.md, docs/generated/http-contract.json
