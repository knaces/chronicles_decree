# Provider presets

**Purpose.** Reach a known service or local program without looking up its address. The API editor starts with a provider: a preset of protocol and address in `ui/nuxtui/src/stores/api-providers.ts`. It is not saved; the row keeps protocol and address, and the editor finds the provider back from them. The most used ones come first: OpenRouter, NanoGPT, then DeepSeek, Anthropic, xAI and OpenAI directly, then the [ChatGPT plan](chatgpt-plan.md); the others follow by name. All presets but OpenRouter, NanoGPT, Anthropic, the ChatGPT plan, KoboldCpp and the picture programs use the `openai` protocol; what a service adds on top of it is not covered. Addresses are the ones in each provider's documentation, checked 2026-12-26 and 2026-12-27:

| Provider | Address | Documentation |
|---|---|---|
| Anthropic | `https://api.anthropic.com/v1` | platform.claude.com, Messages API: [own protocol](providers.md#anthropic) with prompt caching; the key goes in `x-api-key` |
| ArliAI | `https://api.arliai.com/v1` | arliai.com/quick-start |
| Chutes | `https://llm.chutes.ai/v1` | chutes.ai/llms.txt |
| Cohere | `https://api.cohere.ai/compatibility/v1` | docs.cohere.com/docs/compatibility-api |
| DeepInfra | `https://api.deepinfra.com/v1/openai` | docs.deepinfra.com |
| DeepSeek | `https://api.deepseek.com` | api-docs.deepseek.com |
| Featherless | `https://api.featherless.ai/v1` | featherless.ai/llms.txt |
| Fireworks | `https://api.fireworks.ai/inference/v1` | docs.fireworks.ai/tools-sdks/openai-compatibility |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` | aistudio.google.com/docs/openai |
| Groq | `https://api.groq.com/openai/v1` | console.groq.com/docs/openai |
| Infermatic | `https://api.totalgpt.ai/v1` | infermatic.ai/docs |
| LLM Gateway | `https://api.llmgateway.io/v1` | docs.llmgateway.io; its terms allow keeping copies of flagged requests, which the form says |
| Mancer | `https://neuro.mancer.tech/oai/v1` | mancer.tech/resources/api-docs-webui.yml; prices in credits, so none are shown |
| MiniMax | `https://api.minimax.io/v1` | platform.minimax.io |
| Mistral | `https://api.mistral.ai/v1` | docs.mistral.ai/openapi.yaml |
| Moonshot (Kimi) | `https://api.moonshot.ai/v1` | platform.kimi.ai/docs/api/chat |
| Novita | `https://api.novita.ai/openai/v1` | docs.novita.ai/guides/llm-api |
| OpenAI | `https://api.openai.com/v1` | platform.openai.com |
| OpenCode Go | `https://opencode.ai/inference/go/openai/v1` | opencode.ai/docs/go |
| Together | `https://api.together.ai/v1` | docs.together.ai/docs/openai-api-compatibility |
| xAI | `https://api.grok.com/v1` | docs.grok.com |
| Z.AI (GLM) | `https://api.z.ai/api/paas/v4` | docs.z.ai/api-reference/introduction; the Coding Plan's address is for coding tools and not offered |
| llama.cpp server | port 9931 (8080 in older versions) | tools/server/README.md |
| LM Studio, Ollama | ports 1234, 11434 | lmstudio.ai/docs, docs.ollama.com |
| TabbyAPI, text-generation-webui | port 5000 | config_sample.yml, OpenAI API wiki page |
| KoboldCpp | port 5001, own protocol | project wiki |
| Automatic1111, Forge, SD.Next | port 7860, `a1111` protocol; the first two need `--api` | API wiki page, `/docs` of the program |
| ComfyUI | port 8188 (8000 in the desktop app), `comfyui` protocol | docs.comfy.org |
| SwarmUI | port 7801, `swarmui` protocol | docs/API.md of the project |

- A bare host and port (`fixed`) means `/v1` below it for the `openai` and `anthropic` protocols, where all these programs keep the API; the other protocols carry their own paths.
- Mistral's published request schema allows no unknown fields and lacks `stream_options`, so requests to `api.mistral.ai` leave it out.
- Test on an API reads the model list. OpenRouter, NanoGPT, Chutes, DeepInfra, Featherless, LLM Gateway, Mancer, Novita and OpenCode Go show that list without a key, so a passed test says nothing about the key; the editor says so. Test on a chat connection uses the key.
- Each model list names limits, prices and abilities its own way; `server/internal/api/openai.go` reads the names of these providers. A price in an unknown unit is not shown.
- Left out: Perplexity, whose own chat models have ended there; Cerebras, Nebius, Qwen and SiliconFlow, which work through Other.

## Tried for real

- KoboldCpp 1.127.1 (2026-12-30): chat, Stop, swipe, party reply, loaded context size, pictures. Its thinking switch needs `--jinja` on its side and was not tried; its transcription is not used by the app.
- LM Studio 0.4.32 (2026-12-30): chat, Stop, swipe, party reply, reasoning, loaded context size. A thinking model spends the reply's token limit on its thoughts first, so a low `max_tokens` can leave no answer.

## Future hooks

- Web search through Anthropic's own server tool.
