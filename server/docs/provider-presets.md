# Provider presets

**Purpose.** Reach a known service or local program without looking up its address. The API editor starts with a provider: a preset of protocol and address in `ui/nuxtui/src/stores/api-providers.ts`. It is not saved; the row keeps protocol and address, and the editor finds the provider back from them. All presets but OpenRouter, NanoGPT, KoboldCpp and the picture programs use the `openai` protocol; what a service adds on top of it is not covered. Addresses are the ones in each provider's documentation, checked 2026-12-26:

| Provider | Address | Documentation |
|---|---|---|
| Anthropic | `https://api.anthropic.com/v1` | platform.claude.com, OpenAI SDK compatibility: meant for testing, no prompt caching |
| ArliAI | `https://api.arliai.com/v1` | arliai.com/quick-start |
| Chutes | `https://llm.chutes.ai/v1` | chutes.ai/llms.txt |
| DeepSeek | `https://api.deepseek.com` | api-docs.deepseek.com |
| Featherless | `https://api.featherless.ai/v1` | featherless.ai/llms.txt |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` | aistudio.google.com/docs/openai |
| Infermatic | `https://api.totalgpt.ai/v1` | infermatic.ai/docs |
| Mistral | `https://api.mistral.ai/v1` | docs.mistral.ai/openapi.yaml |
| OpenAI | `https://api.openai.com/v1` | platform.openai.com |
| OpenCode Go | `https://opencode.ai/inference/go/openai/v1` | opencode.ai/docs/go |
| llama.cpp server | port 9931 (8080 in older versions) | tools/server/README.md |
| LM Studio, Ollama | ports 1234, 11434 | lmstudio.ai/docs, docs.ollama.com |
| TabbyAPI, text-generation-webui | port 5000 | config_sample.yml, OpenAI API wiki page |
| KoboldCpp | port 5001, own protocol | project wiki |
| Automatic1111, Forge, SD.Next | port 7860, `a1111` protocol; the first two need `--api` | API wiki page, `/docs` of the program |
| ComfyUI | port 8188 (8000 in the desktop app), `comfyui` protocol | docs.comfy.org |
| SwarmUI | port 7801, `swarmui` protocol | docs/API.md of the project |

- A bare host and port (`fixed`) means `/v1` below it for the `openai` protocol, where all these programs keep the API; the other protocols carry their own paths.
- Mistral's published request schema allows no unknown fields and lacks `stream_options`, so requests to `api.mistral.ai` leave it out.
- Test on an API reads the model list. OpenRouter, NanoGPT, Chutes, Featherless and OpenCode Go show that list without a key, so a passed test says nothing about the key; the editor says so. Test on a chat connection uses the key.
