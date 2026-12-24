// Records golden browser-ONNX parity fixtures from the LIVE companion sidecar
// (spec: docs/plans/browser-compression-c2.md, phase P3).
//
// Usage (from ui/nuxtui, companion venv running on 127.0.0.1:8099):
//   node scripts/record-compression-fixtures.mjs
// Env overrides:
//   COMPRESSION_SIDECAR_URL   sidecar base URL (default http://127.0.0.1:8099)
//   COMPRESSION_FIXTURE_MODELS comma-separated sidecar model ids to record
//                             (default: mbert + xlm-roberta-large; set to the
//                             mbert id only to record the mandatory set alone)
//   COMPRESSION_REQUEST_TIMEOUT_MS per-request timeout (default 1800000; the
//                             first request per model downloads the model)
//
// Every expected_text below comes from a real POST /compress response; this
// script never fabricates fixture data. Fixture texts are deterministic
// constants (no timestamps, no randomness). Run against the sidecar started
// with the self-contained companion venv, e.g.:
//   companion\.venv\Scripts\python.exe companion\compressor_server.py --host 127.0.0.1 --port 8099

import { mkdir, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SIDECAR_URL = (process.env.COMPRESSION_SIDECAR_URL ?? 'http://127.0.0.1:8099').replace(/\/+$/, '');
const REQUEST_TIMEOUT_MS = Number(process.env.COMPRESSION_REQUEST_TIMEOUT_MS ?? 1_800_000);
const HEALTH_TIMEOUT_MS = 300_000;

const MBERT = 'microsoft/llmlingua-2-bert-base-multilingual-cased-meetingbank';
const XLARGE = 'microsoft/llmlingua-2-xlm-roberta-large-meetingbank';
const DEFAULT_MODELS = [MBERT, XLARGE];
const MODELS = (process.env.COMPRESSION_FIXTURE_MODELS ?? '')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);
const TARGET_MODELS = MODELS.length > 0 ? MODELS : DEFAULT_MODELS;

// Sidecar defaults, mirrored from companion/compressor_server.py:59 and :364-377.
const DEFAULT_FORCE_TOKENS = ['\n', '"', '*', '!', '?', 'I', 'you', 'he', 'she', 'they', 'not', 'no', 'never', 'Not', 'No', 'Never'];
const DEFAULT_DROP_CONSECUTIVE = true;
const QUANTIZE = 'auto';
const RATES = [0.5, 0.8];
// Canary text/rate MUST match the worker-owned constants in
// src/compression/manifest.ts (CANARY_TEXT / CANARY_RATE): this golden is
// pinned there as the browser worker's integrity canary (id "canary" below).
const CANARY_RATE = 0.5;

// Each text stays well under 400 WordPiece tokens (roughly <= 260 English
// words; the Japanese sample is ~190 characters). The 512-token window path
// is covered by unit tests, not this model gate (c2 spec, Parity gate).
const FIXTURE_TEXTS = [
  {
    slug: 'narrative-prose',
    text: 'The lighthouse keeper climbed the iron stairs before dawn, carrying a lantern in one hand and a bundle of oil-stained rags in the other, while the wind drove salt spray against the glass and rattled the door in its frame far below. He had tended the light for nineteen winters, through storms that tore shingles from the cottages and left the harbor choked with broken spars, and he knew every creak of the tower the way other men knew the lines of their own palms. When the lamp finally caught and turned its slow gold eye across the black water, he stood a moment in the warmth of it, listening to the fog bell answer from the headland, and thought of the letter waiting unopened in his coat pocket.',
  },
  {
    slug: 'dialogue',
    text: '"You knew the bridge was unsafe," Mara said, and her voice shook despite the effort she made to keep it level. "You knew, and you still sent the wagons across at first light." Tomas did not answer at once. He stared at the broken timbers sliding past in the current, his jaw working, and when he finally spoke his words came rough and quiet. "I knew the river was high. I did not know the north pier had cracked." "That is the same thing!" she cried. "No," he said. "It is not the same thing, and you know it."',
  },
  {
    slug: 'mixed-prose-dialogue',
    text: 'Elena found the letter tucked inside the cover of her grandmother\'s cookbook, where the pages smelled of cinnamon and woodsmoke. "My dearest girl," it began, in handwriting gone spidery with age, "if you are reading this, then the house has passed to you, and I am sorry for the trouble it will cause." Elena laughed aloud, startling the cat from the windowsill. "Trouble?" she said to the empty kitchen. "Grandmother, you left me a house with no roof on the east wing." The cat regarded her with enormous indifference, and outside the rain went on drumming the garden path into mud. She turned the page, and her smile faded as she read what came next.',
  },
  {
    slug: 'markdown-quotes',
    text: '## Chapter Twelve\n\nThe innkeeper, a broad woman named **Berta** with flour on her sleeves, set down two bowls of stew and said, "Eat first. Questions after."\n\n> *When the road is closed by snow, the valley keeps its own counsel.*\n\nJonah read the carved sign above the door twice before he spoke. "This place isn\'t on any map we bought in the city," he muttered. "Did you notice?" His sister nodded, watching the fire. "I noticed the *other* sign," she said. "The one that warned us not to stop here." Outside, something moved between the pines, and then was still.',
  },
  {
    slug: 'short-turn',
    text: 'She lowered the letter, folded it once, and pressed it into his palm. "Burn it before dawn," she whispered. "And do not look back when you hear the bell."',
  },
  {
    slug: 'japanese-narrative',
    text: '港の灯りが霧の中でぼんやり揺れていた。雪乃は荷物を肩にかけ直し、濡れた石畳の上をそっと歩いた。「もう船は出てしまったの？」と彼女は尋ねた。老いた船頭は首を横に振り、「潮が引くまで待つしかないよ」と答えた。彼女は笑って、温かい缶のお茶を彼に渡した。「じゃあ、話でもしよう。あんたがこの港に来たばかりの頃のこと、聞かせて。」船頭は遠くを見て、静かに語り始めた。',
  },
];

const CANARY_TEXT =
  'The old lighthouse keeper climbed the spiral stairs before dawn, carrying a lantern, a thermos, and a letter he had read three times. "You kept the light burning," she said, "and I kept my promise."';

function formatRate(rate) {
  return String(rate);
}

async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function waitForHealthy() {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  let lastError = '';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${SIDECAR_URL}/health`);
      const payload = await response.json();
      if (response.ok && payload.ready === true) {
        return payload;
      }
      lastError = JSON.stringify(payload);
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error(`sidecar at ${SIDECAR_URL} never became ready within ${HEALTH_TIMEOUT_MS}ms; last health/error: ${lastError}`);
}

async function compressOnce({ text, rate, model }) {
  const response = await fetchWithTimeout(`${SIDECAR_URL}/compress`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text,
      rate,
      model,
      quantize: QUANTIZE,
      force_tokens: DEFAULT_FORCE_TOKENS,
      drop_consecutive: DEFAULT_DROP_CONSECUTIVE,
    }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`POST /compress failed (${response.status}) for model ${model} rate ${rate}: ${JSON.stringify(payload)}`);
  }
  if (typeof payload.text !== 'string') {
    throw new Error(`POST /compress returned no text for model ${model} rate ${rate}: ${JSON.stringify(payload)}`);
  }
  return payload;
}

async function main() {
  const health = await waitForHealthy();
  console.log(`sidecar ready: ${JSON.stringify(health)}`);

  const fixtures = [];
  const seen = new Set();
  const failures = [];

  const record = async (entry) => {
    const key = JSON.stringify([
      entry.model,
      entry.rate,
      entry.force_tokens,
      entry.drop_consecutive,
      entry.input,
    ]);
    if (seen.has(key)) {
      console.log(`skip duplicate ${entry.id} (${entry.model} @ ${entry.rate})`);
      return;
    }
    seen.add(key);
    const response = await compressOnce({
      text: entry.input,
      rate: entry.rate,
      model: entry.model,
    });
    const model = typeof response.model === 'string' && response.model ? response.model : entry.model;
    const recorded = {
      id: entry.id,
      model,
      rate: entry.rate,
      quantize: typeof response.quantize === 'string' && response.quantize ? response.quantize : QUANTIZE,
      force_tokens: [...DEFAULT_FORCE_TOKENS],
      drop_consecutive: DEFAULT_DROP_CONSECUTIVE,
      input: entry.input,
      expected_text: response.text,
    };
    fixtures.push(recorded);
    console.log(
      `recorded ${recorded.id} model=${recorded.model} rate=${recorded.rate} quantize=${recorded.quantize} chars ${recorded.input.length} -> ${recorded.expected_text.length}`,
    );
  };

  for (const model of TARGET_MODELS) {
    try {
      for (const { slug, text } of FIXTURE_TEXTS) {
        for (const rate of RATES) {
          await record({ id: `${slug}@${formatRate(rate)}`, model, rate, input: text });
        }
      }
      await record({ id: 'canary', model, rate: CANARY_RATE, input: CANARY_TEXT });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push({ model, error: message });
      console.error(`model ${model} failed: ${message}; continuing with remaining models`);
    }
  }

  if (fixtures.length === 0) {
    throw new Error(`no fixtures recorded; failures: ${JSON.stringify(failures)}`);
  }

  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const outPath = join(scriptDir, '..', 'tests', 'fixtures', 'compression-parity.json');
  await mkdir(dirname(outPath), { recursive: true });
  const tmpPath = `${outPath}.tmp`;
  await writeFile(tmpPath, `${JSON.stringify(fixtures, null, 2)}\n`, 'utf8');
  await rename(tmpPath, outPath);

  const stats = await stat(outPath);
  const byModel = {};
  for (const fixture of fixtures) {
    byModel[fixture.model] = (byModel[fixture.model] ?? 0) + 1;
  }
  console.log(`wrote ${outPath} (${stats.size} bytes)`);
  console.log(`fixtures per model: ${JSON.stringify(byModel)}`);
  if (failures.length > 0) {
    console.error(`FAILURES (fixture file contains only successful models): ${JSON.stringify(failures)}`);
    process.exitCode = 1;
  }
}

await main();
