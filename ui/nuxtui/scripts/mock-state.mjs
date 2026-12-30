// Seeded in-memory state for the dev-only mock API (ui/nuxtui/scripts).
// Tooling only: never imported by src/. Shapes follow the server HTTP
// contract (snake_case, int64 unix-ms timestamps, integer revisions).
// `authTokens` (mock signed-token registry keyed by opaque token) and
// `authThrottle` (verification limit entries keyed `action|account|ip`) are
// recreated by resetMockState like the rest of the mock state.

import { makePngBuffer, makeToneWav, deepMerge, identityDateCode, identityFormatDate } from './mock-util.mjs';
import { defaultsSnapshot, schemaValueError, validateProfileValues } from './mock-contract.mjs';

function makeSeedState({ emptyAccounts = false, fresh = false } = {}) {
  const BASE = Date.now() - 6 * 3600 * 1000;
  const seedDateTime = new Date(BASE);
  const seedCode = identityDateCode(seedDateTime);
  const seedDate = identityFormatDate(seedDateTime);
  let t = 0;
  const ts = () => BASE + ++t * 1000;
  const days = (n) => BASE + n * 86400000;

  // --- Auth / accounts / sessions -------------------------------------------
  const userAdmin = {
    id: 'u1',
    username: 'admin',
    password: 'admin',
    is_admin: true,
    active: true,
    has_password: true,
    created_at: ts(),
    updated_at: ts(),
    revision: 1,
  };
  const userGuest = {
    id: 'u2',
    username: 'guest',
    password: 'guestpass',
    is_admin: false,
    active: true,
    has_password: true,
    created_at: ts(),
    updated_at: ts(),
    revision: 1,
  };
  const signingKeys = [{ id: 'key1', created_at: ts(), retired_at: 0 }];
  const audit = [
    {
      id: 'aud1',
      account_id: 'u1',
      event: 'setup',
      detail: { username: 'admin' },
      created_at: ts(),
    },
  ];

  // --- System / admin --------------------------------------------------------
  const companion = {
    enabled: true,
    endpoint: 'http://127.0.0.1:8099',
    liveness: false,
    managed: false,
    runtime: 'node',
    ready: false,
    restarts: 0,
    running: false,
    script: 'companion/dist/compressor_server.mjs',
    state: 'stopped',
  };
  const appCatalog = (defaultsSnapshot.catalogs ?? []).find((c) => c.id === 'app');
  const appDefaultListen = deepMerge({}, appCatalog?.values ?? {}).server?.listen ?? '127.0.0.1:8080';
  const syscontrol = {
    started_at: ts(),
    version: '0.1.0-mock',
    listen: appDefaultListen,
    restart_reasons: [],
    restart_required: false,
    companion,
    compression: { enabled: false, provider: '', ready: false },
  };
  const backupManifest = {
    format: 'chronicles-decree-backup',
    version: 2,
    created_at: ts(),
    app_version: '0.1.0-mock',
    files: [
      { path: 'App_Core.db', size: 40960, sha256: 'a'.repeat(64) },
      { path: 'profile.db', size: 143360, sha256: 'b'.repeat(64) },
    ],
  };
  const backups = [
    {
      name: 'backup-20261201-090000',
      bytes: 184320,
      files: 2,
      created_at: ts(),
      manifest: backupManifest,
    },
  ];

  // --- Providers / secrets ---------------------------------------------------
  const secrets = [
    {
      name: 'openai-key',
      account: 'mock-openai',
      value: 'sk-mock-secret-value-0000',
      created_at: ts(),
      updated_at: ts(),
      revision: 1,
    },
  ];
  const apis = [
    {
      id: 'api1',
      name: 'OpenAI',
      protocol: 'openai',
      base_url: 'https://api.openai.com/v1',
      endpoint_mode: 'api',
      fixed_host: '',
      fixed_port: 0,
      auth_mode: 'bearer',
      auth_header: '',
      secret_name: 'openai-key',
      extra_headers: {},
      max_concurrency: 4,
      created_at: ts(),
      updated_at: ts(),
      revision: 1,
    },
  ];
  const mkConn = (id, name, type, model, contextSize, options = {}) => ({
    id,
    name,
    type,
    api_id: 'api1',
    model,
    tokenizer: '',
    context_size: contextSize,
    options,
    provider_config: {},
    extra_headers: {},
    max_concurrency: 2,
    scroll: {},
    party: {},
    created_at: ts(),
    updated_at: ts(),
    revision: 1,
  });
  const connections = [
    mkConn('conn1', 'Chat Fast', 'chat', 'gpt-4o-mini', 8192, { temperature: 0.8, top_p: 0.95 }),
    mkConn('conn2', 'Universe Long', 'chat', 'gpt-4o', 32768, { temperature: 0.7 }),
    mkConn('conn3', 'Mock Image', 'image', 'mock-image', 8192, {}),
  ];
  // Routers list prices, NanoGPT also what its subscription includes.
  const routerModel = (provider, model, context, output, cost = {}) => ({
    id: `${provider}/${model}`,
    provider,
    model,
    name: model,
    context_window: context,
    max_output_tokens: output,
    capabilities: ['chat'],
    cost,
  });
  const price = (input, out, cached) => ({
    input_cost_per_million: input,
    output_cost_per_million: out,
    ...(cached ? { cached_input_cost_per_million: cached } : {}),
  });
  const models = [
    routerModel('openrouter', 'anthropic/claude-sonnet-4.6', 1000000, 64000, price(3, 15, 0.3)),
    routerModel('openrouter', 'deepseek/deepseek-v3.2', 163840, 65536, price(0.25, 0.4, 0.025)),
    routerModel('openrouter', 'meta-llama/llama-3.3-70b-instruct:free', 65536, 8192),
    routerModel('openrouter', 'openrouter/auto', 2000000, 0),
    routerModel('nanogpt', 'anthropic/claude-sonnet-4.6', 1000000, 64000, { ...price(3, 15, 0.3), subscription_included: false }),
    routerModel('nanogpt', 'deepseek/deepseek-v3.2', 163840, 65536, {
      ...price(0.27, 0.42, 0.027),
      subscription_included: true,
      subscription_input_multiplier: 1,
    }),
    routerModel('nanogpt', 'zai-org/glm-5', 200000, 65536, {
      ...price(1, 3.2, 0.2),
      subscription_included: true,
      subscription_input_multiplier: 2,
    }),
    {
      id: 'openai/gpt-4o-mini',
      provider: 'openai',
      model: 'gpt-4o-mini',
      name: 'GPT-4o mini',
      context_window: 128000,
      max_output_tokens: 16384,
      capabilities: ['chat', 'vision'],
    },
    {
      id: 'openai/gpt-4o',
      provider: 'openai',
      model: 'gpt-4o',
      name: 'GPT-4o',
      context_window: 128000,
      max_output_tokens: 16384,
      capabilities: ['chat', 'vision', 'reasoning'],
    },
    {
      id: 'openai/gpt-4.1-mini',
      provider: 'openai',
      model: 'gpt-4.1-mini',
      name: 'GPT-4.1 mini',
      context_window: 1000000,
      // The provider lists more than the catalog knows.
      listed_context: 1047576,
      max_output_tokens: 32768,
      capabilities: ['chat'],
    },
    {
      id: 'koboldcpp/llama-3.1-8b',
      provider: 'koboldcpp',
      model: 'llama-3.1-8b',
      name: 'Llama 3.1 8B (local mock)',
      context_window: 8192,
      max_output_tokens: 2048,
      capabilities: ['chat'],
    },
  ];

  // --- Profile defaults / config (generated from server defaults) -------------
  for (const catalog of defaultsSnapshot.catalogs ?? []) {
    const err = schemaValueError(catalog.schema, catalog.values, `defaults.${catalog.id}`);
    if (err) throw new Error(`mock-state: generated catalog invalid: ${err}`);
  }
  const defaultsValues = JSON.parse(JSON.stringify(defaultsSnapshot.profile_values ?? {}));
  const defaults = {
    catalog_hash: defaultsSnapshot.catalog_hash,
    configs: JSON.parse(JSON.stringify(defaultsSnapshot.catalogs ?? [])),
    defines: (defaultsSnapshot.defines ?? []).map((d) => ({ path: d.path, format: d.format })),
    skipped: false,
    skippedAt: 0,
  };
  // A new profile has no connections yet.
  const profileOverrides = {
    generation: { api_slots: 4 },
    ...(fresh
      ? {}
      : { chat: { connection_id: 'conn1' }, image: { connection_id: 'conn3' }, guided: { connection_id: 'conn2' } }),
  };
  const profile = {
    values: deepMerge(defaultsValues, profileOverrides),
    revision: 1,
    updated_at: ts(),
  };

  // --- Guided catalog (generated from server shipped defines) ----------------
  const guidedDefs = new Map(
    (defaultsSnapshot.guided?.definitions ?? []).map((def) => [def.kind, def]),
  );
  const guided = {
    catalog_version: defaultsSnapshot.guided?.catalog_version ?? '',
    scopes: (defaultsSnapshot.guided?.kinds ?? []).map((kind) => ({
      kind: kind.kind,
      label: kind.label,
      description: kind.description ?? '',
      next_kinds: Array.isArray(kind.next_kinds) ? [...kind.next_kinds] : [],
      version: guidedDefs.get(kind.kind)?.version ?? '',
      research: kind.research === true,
    })),
    templates: Object.fromEntries(
      (defaultsSnapshot.guided?.definitions ?? []).map((def) => [def.kind, def.template]),
    ),
    schemas: Object.fromEntries(
      (defaultsSnapshot.guided?.definitions ?? []).map((def) => [def.kind, def.schema]),
    ),
  };

  // --- Extension definition (embedded on the universe card) ------------------
  const extensionDefinition = {
    ext_uid: 'demo.stats',
    name: 'stats',
    title: 'Demo Stats',
    description: 'Tracks party hit points and mood as chat-scoped records.',
    nonce: undefined,
    namespaces: [
      {
        name: 'stats',
        label: 'Stats',
        description: 'Per-entry stat block for one tracked character or object.',
        section: 'party',
        fields: [
          { name: 'hp', type: 'number', label: 'HP', description: 'Hit points', default: 10 },
          { name: 'mood', type: 'string', label: 'Mood', description: 'Current mood', default: 'calm' },
        ],
        schema: {
          type: 'object',
          properties: { hp: { type: 'number' }, mood: { type: 'string' } },
          required: ['hp'],
        },
      },
    ],
    commands: [
      {
        name: 'store',
        target: 'stats',
        description: 'Set/get/delete records',
        args_schema: { type: 'object' },
      },
    ],
    init: {},
    surfaces: ['user', 'universe'],
    prompt: { enabled: true, order: 10 },
  };
  delete extensionDefinition.nonce;

  // --- Universe cards --------------------------------------------------------
  const g1Text =
    'Rain drums against the tavern windows while the hearth crackles low. Mara Vell looks up from polishing a tankard and nods toward the empty stool beside the fire.';
  const g2Text =
    'The fire has burned down to embers and the common room is nearly empty. A single lamp still burns behind the bar, and the cellar door stands ajar.';
  const g3Text =
    'The airlock hisses open and cold recycled air rushes past you. Docking Bay 7 is dark except for a single amber beacon blinking over a sealed cargo crate.';

  const universes = [
    {
      id: 'u1',
      name: `${seedCode}_The Ember Tavern`,
      display_name: 'The Ember Tavern',
      created_date: seedDate,
      data: {
        instructions: [
          {
            name: 'Setting',
            instructions:
              'You narrate a cozy fantasy tavern story in second person. Ground every reply in the senses: firelight, rain, old wood, and the people in the room.',
            scope: ['user', 'party', 'universe'],
            default_toggle: true,
          },
          {
            name: 'Voice',
            instructions:
              "Write vivid, restrained prose. Let NPCs speak in their own voices and never decide the player character's actions for them.",
            scope: ['user', 'party', 'universe'],
            default_toggle: true,
          },
        ],
        post_instructions: [
          {
            name: 'Style Lock',
            instructions: 'Keep replies under 200 words and end on a concrete image or a small hook.',
            scope: ['user'],
          },
        ],
        example:
          'Mara slides a warm cup across the bar. "Storm\'s getting worse. You picked a good night to stay in."',
        scenarios: [
          {
            name: 'A Rainy Evening',
            note: 'A storm has driven travelers into the Ember Tavern for the night.',
            instruction:
              'The storm keeps everyone indoors. The silver key and the cellar door are rumors that grow louder as the night deepens.',
            greetings: [g1Text, g2Text],
            image_style: 'warm painterly tavern interior',
          },
          {
            name: 'The Cellar Door',
            note: 'The tavern has emptied and the cellar door will not stay shut.',
            instruction:
              'Keep the mystery quiet and practical. The cellar is dark, cold, and older than the tavern above it.',
            greetings: [
              'A cold draft slips from beneath the cellar door and the lamp above the bar flickers once.',
            ],
            image_style: 'dim candlelit cellar stair',
          },
        ],
        characters: [
          {
            key: 'mara',
            name: 'Mara Vell',
            tags: ['npc', 'innkeeper'],
            data: {
              description: { description: 'Innkeeper of the Ember Tavern, steady-handed and sharper than she lets on.' },
              personality: 'Practical, warm, and quietly watchful.',
              example: '"Storm\'s getting worse. You picked a good night to stay in."',
            },
          },
          {
            key: 'dorn',
            name: 'Dorn the Wanderer',
            tags: ['npc', 'traveler'],
            data: {
              description: { description: 'A weathered mapmaker who has walked the river road for twenty years.' },
              personality: 'Cautious, dry-humored, patient.',
              example: '"I have seen a key like that before, and I would not follow it underground alone."',
            },
          },
        ],
        lorebook: [
          {
            key: 'The Silver Key',
            position: 0,
            spec: {
              description:
                'The silver key is cold to the touch and bears a tiny ember mark on its bow. It opens the cellar door beneath the Ember Tavern, but only when the hearth burns low.',
              priority: 10,
              transient: true,
              ignore_budget: true,
            },
          },
        ],
        regex: { request: [], response: [] },
        extensions: [extensionDefinition],
        note: 'Seed demo universe',
      },
      tags: ['demo', 'fantasy'],
      created_by: 'admin',
      version: '1.0',
      fingerprint: 'fp-u1',
      created_at: ts(),
      updated_at: ts(),
      revision: 1,
    },
    {
      id: 'u2',
      name: `${seedCode}_Starfall Station`,
      display_name: 'Starfall Station',
      created_date: seedDate,
      data: {
        instructions: [
          {
            name: 'Station Systems',
            instructions:
              'You narrate a tense science fiction survival story aboard Starfall Station. Keep technology plausible and pressure constant.',
            scope: ['user', 'party', 'universe'],
            default_toggle: true,
          },
        ],
        post_instructions: [
          {
            name: 'Station Log',
            instructions: 'When danger rises, end the reply with a short station status line.',
            scope: ['user'],
          },
        ],
        example:
          'The Keeper\'s voice comes from everywhere at once. "Docking Bay 7 has been sealed for eleven years. Please do not open the crate."',
        scenarios: [
          {
            name: 'Docking Bay 7',
            note: 'The airlock cycles open onto a silent cargo bay and one blinking beacon.',
            instruction: 'The bay is cold, dark, and full of sealed cargo. The station AI is helpful until it is not.',
            greetings: [g3Text],
            image_style: 'cold neon science fiction',
          },
        ],
        characters: [
          {
            key: 'keeper',
            name: 'Station Keeper',
            tags: ['ai'],
            data: {
              description: { description: 'A patient synthetic voice that speaks through the station speakers.' },
              personality: 'Polite, patient, softly insistent.',
            },
          },
        ],
        lorebook: [],
        regex: { request: [], response: [] },
        extensions: [],
        note: '',
      },
      tags: ['demo', 'sci-fi'],
      created_by: 'admin',
      version: '1.0',
      fingerprint: 'fp-u2',
      created_at: ts(),
      updated_at: ts(),
      revision: 1,
    },
  ];

  // --- Characters -------------------------------------------------------------
  const characters = [
    {
      id: 'ch1',
      name: `${seedCode}_Mara Vell`,
      display_name: 'Mara Vell',
      created_date: seedDate,
      persona: false,
      data: {
        description: { description: 'Innkeeper of the Ember Tavern, steady-handed and sharper than she lets on.' },
        appearance: 'Sturdy woman in her forties, auburn hair in a loose bun, green wool dress, a ring of old keys at her belt.',
        personality: 'Practical, warm, quietly watchful, fond of plain speech and old songs.',
        example: '"Storm\'s getting worse. You picked a good night to stay in."',
        entries: [
          {
            key: 'Silver Key',
            position: 0,
            spec: {
              description:
                'Mara keeps the silver key on her ring but pretends the cellar lock has been broken for years.',
              enabled: true,
            },
          },
        ],
      },
      tags: ['innkeeper', 'demo'],
      created_by: 'admin',
      version: '1.0',
      fingerprint: 'fp-ch1',
      created_at: ts(),
      updated_at: ts(),
      revision: 1,
    },
    {
      id: 'ch2',
      name: `${seedCode}_Dorn the Wanderer`,
      display_name: 'Dorn the Wanderer',
      created_date: seedDate,
      persona: false,
      data: {
        description: { description: 'A weathered mapmaker who has walked the river road for twenty years.' },
        personality: 'Cautious, dry-humored, loyal once trust is earned.',
        example: '"I have seen a key like that before, and I would not follow it underground alone."',
        entries: [
          {
            key: 'The River Bend',
            position: 0,
            spec: {
              description: 'Dorn marked a spot near the river bend where the old road disappears into the hills.',
              enabled: true,
            },
          },
        ],
      },
      tags: ['traveler', 'demo'],
      created_by: 'admin',
      version: '1.0',
      fingerprint: 'fp-ch2',
      created_at: ts(),
      updated_at: ts(),
      revision: 1,
    },
  ];

  // --- Profile lorebooks + entries -------------------------------------------
  const lorebooks = [
    {
      id: 'lb1',
      name: `${seedCode}_Ember Tavern Lore`,
      display_name: 'Ember Tavern Lore',
      created_date: seedDate,
      home: 'user',
      created_by: 'admin',
      version: '1.0',
      tags: ['demo', 'fantasy'],
      note: 'The tavern, its guests, and what the cellar hides',
      created_at: ts(),
      updated_at: ts(),
      revision: 1,
    },
    {
      id: 'lb2',
      name: `${seedCode}_Wanderer Notes`,
      display_name: 'Wanderer Notes',
      created_date: seedDate,
      home: 'user',
      created_by: 'admin',
      version: '1.0',
      tags: ['notes'],
      created_at: ts(),
      updated_at: ts(),
      revision: 1,
    },
  ];
  const lorebookEntries = {
    lb1: [
      {
        id: 'le1',
        book_id: 'lb1',
        key: 'The Ember Tavern',
        position: 0,
        spec: {
          description:
            'The Ember Tavern is the oldest building in Ashford. Its hearth has never gone cold, and its cellar door is always locked at night.',
          priority: 5,
          surfaces: ['user', 'party'],
        },
        created_at: ts(),
        updated_at: ts(),
        revision: 1,
      },
      {
        id: 'le2',
        book_id: 'lb1',
        key: 'Mara Vell',
        position: 1,
        spec: {
          description:
            'Mara Vell keeps the Ember Tavern. She knows every regular by name and keeps a ring of old keys beneath the bar.',
          priority: 5,
          surfaces: ['user', 'party'],
        },
        created_at: ts(),
        updated_at: ts(),
        revision: 1,
      },
    ],
    lb2: [
      {
        id: 'le3',
        book_id: 'lb2',
        key: 'The Silver Key',
        position: 0,
        spec: {
          description:
            'The silver key is cold to the touch and bears a tiny ember mark on its bow. It opens the cellar door beneath the Ember Tavern, but only when the hearth burns low.',
          transient: true,
          ignore_budget: true,
          priority: 10,
        },
        created_at: ts(),
        updated_at: ts(),
        revision: 1,
      },
    ],
  };

  // --- Promptbook -------------------------------------------------------------
  const promptbook = [
    {
      id: 'pb1',
      name: 'core-director',
      placement: 'instruction',
      text: 'You are a careful narrative director. Keep continuity with established facts and let characters act from their own motives.',
      scope: [],
      created_by: 'system',
      version: '1.0',
      tags: ['shipped'],
      fingerprint: 'fp-pb1',
      created_at: ts(),
      updated_at: ts(),
      revision: 1,
    },
    {
      id: 'pb2',
      name: 'reply-shape',
      placement: 'post',
      text: 'End replies on a question or a small hook that invites the next move.',
      scope: ['user'],
      created_by: 'admin',
      version: '1.0',
      tags: [],
      note: 'For chats that stall: the AI always leaves you something to answer',
      fingerprint: 'fp-pb2',
      created_at: ts(),
      updated_at: ts(),
      revision: 1,
    },
  ];

  // --- Quick replies ----------------------------------------------------------
  const quickReplies = [
    {
      id: 'qr1',
      name: 'Greeting',
      shortcut: '/greet',
      text: 'Hello there! It is good to see you.',
      category: 'social',
      position: 0,
      created_at: ts(),
      updated_at: ts(),
      revision: 1,
    },
    {
      id: 'qr2',
      name: 'Continue scene',
      shortcut: '',
      text: '(OOC: Continue scene)',
      category: '',
      scope: ['narrative'],
      position: 1,
      created_at: ts(),
      updated_at: ts(),
      revision: 1,
    },
    {
      id: 'qr3',
      name: 'Summarize',
      shortcut: '/summary-prompt',
      text: '(OOC: Pause the scene and summarize the story so far in a few short bullet points)',
      category: 'meta',
      scope: ['narrative'],
      position: 2,
      created_at: ts(),
      updated_at: ts(),
      revision: 1,
    },
    {
      id: 'qr4',
      name: 'New topic',
      shortcut: '',
      text: '(OOC: Bring up something new to talk about)',
      category: '',
      scope: ['free-form'],
      position: 3,
      created_at: ts(),
      updated_at: ts(),
      revision: 1,
    },
  ];

  // --- Entity media (closed image MIME set, PNG bytes) -----------------------
  const pngBytes = makePngBuffer();
  const mkMediaAsset = (id, tags, note) => ({
    id,
    short_id: `${tags[0]}-1`,
    mime: 'image/png',
    size_bytes: pngBytes.length,
    tags,
    note,
    created_at: ts(),
    updated_at: ts(),
    revision: 1,
    _bytes: Buffer.from(pngBytes),
  });
  const mkTrack = (id, name, tags, hertz) => {
    const bytes = makeToneWav(hertz, 12);
    return { ...mkMediaAsset(id, tags, name), short_id: id, mime: 'audio/wav', size_bytes: bytes.length, _bytes: bytes };
  };
  const media = {
    chat: {},
    profile: {
      music: [
        mkTrack('tr3', 'Slow river', ['mood:calm', 'category:Fantasy'], 220),
        mkTrack('tr4', 'Low strings', ['mood:tense', 'category:Horror'], 110),
      ],
    },
    character: {
      ch1: [mkMediaAsset('ga3', ['portrait'], 'Mara behind the bar.')],
      ch2: [mkMediaAsset('ga4', ['portrait'], 'Dorn with his map.')],
    },
    universe: {
      u1: [mkMediaAsset('ga1', ['tavern', 'hero'], 'Tavern exterior at dusk.'), mkTrack('tr1', 'Hearth and rain', ['mood:calm', 'tavern'], 262), mkTrack('tr2', 'Quiet inn', ['mood:calm', 'mood:cheerful'], 330)],
      u2: [mkMediaAsset('ga2', ['station', 'hero'], 'Starfall Station over the nebula.')],
    },
  };

  // --- Chats ------------------------------------------------------------------
  const mkRow = (id, position, fields) => ({
    id,
    position,
    parent: fields.parent ?? '',
    role: fields.role,
    author: fields.author ?? '',
    member_id: fields.member_id ?? '',
    text: fields.text ?? '',
    origin: fields.origin ?? '',
    meta: fields.meta ?? {},
    turn_ordinal: fields.turn_ordinal ?? 0,
    variants: [],
    variant_index: 0,
    created_at: ts(),
    updated_at: ts(),
    revision: 1,
    _summary: '',
    _compressed_text: '',
    _compressed_at: 0,
    _compressed_model: '',
  });
  const mkNote = (over) => ({
    id: over.id,
    entry_id: over.entry_id,
    lorebook_id: over.lorebook_id ?? '',
    book_scope: over.book_scope ?? 'chat',
    position: over.position ?? 0,
    enabled: over.enabled ?? true,
    comment: over.comment ?? '',
    title: over.title ?? '',
    text: over.text ?? '',
    created_at: ts(),
    updated_at: ts(),
    revision: 1,
  });

  const c1SettingsUpdated = ts();
  const c1 = {
    id: 'c1',
    name: 'The Tavern Meeting',
    created_at: ts(),
    updated_at: ts(),
    revision: 1,
    settings: {
      values: {
        universe_id: 'u1',
        scenario: 'A Rainy Evening',
        connection_id: 'conn1',
        'promptbook.refs': ['pb2'],
        greetings: [g1Text, g2Text],
        greeting_index: 0,
      },
      revision: 1,
      updated_at: c1SettingsUpdated,
    },
    rows: [
      mkRow('r1', 0, {
        role: 'assistant',
        author: 'The Ember Tavern',
        text: g1Text,
        origin: 'greeting',
        meta: { phase: 'greeting' },
        turn_ordinal: 0,
      }),
      mkRow('r2', 1000, {
        role: 'user',
        author: 'The Traveller',
        text: 'I shake the rain from my cloak and ask Mara about the silver key.',
        meta: {},
        turn_ordinal: 1,
      }),
      mkRow('r3', 2000, {
        parent: 'r2',
        role: 'assistant',
        author: 'Assistant',
        text: 'Mara sets the tankard down and studies you for a moment. "A silver key, you say? That is a story the cellar has been keeping to itself." She glances toward the back room, where the firelight does not quite reach.',
        meta: { phase: 'reply', job_id: 'job-seed-1' },
        turn_ordinal: 1,
      }),
      mkRow('r4', 3000, {
        parent: 'r2',
        role: 'assistant',
        author: 'Mara Vell',
        member_id: 'pm1',
        text: 'Mara leans on the bar and adds, "If you mean to go down there, take a lamp. The stairs have a way of moving in the dark."',
        origin: 'party',
        meta: { phase: 'party', job_id: 'job-seed-1' },
        turn_ordinal: 1,
      }),
      mkRow('r5', 4000, {
        role: 'user',
        author: 'The Traveller',
        text: 'I ask Dorn what he knows about the key and the cellar door.',
        meta: {},
        turn_ordinal: 2,
      }),
      mkRow('r6', 5000, {
        parent: 'r5',
        role: 'assistant',
        author: 'Assistant',
        text: 'Dorn folds his map slowly and taps a spot near the river bend. "I have seen a key like that before," he says, "and I would not follow it underground alone."',
        meta: { phase: 'reply', job_id: 'job-seed-2' },
        turn_ordinal: 2,
      }),
      mkRow('r7', 6000, {
        parent: 'r5',
        role: 'assistant',
        author: 'The Ember Tavern',
        text: 'Somewhere below the tavern floor, a floorboard creaks as though someone has shifted their weight in the dark.',
        origin: 'universe',
        meta: { phase: 'universe', job_id: 'job-seed-2', music: { play: 'triumphant, bold brass', at: 1 } },
        turn_ordinal: 2,
      }),
      mkRow('r8', 7000, {
        parent: 'r5',
        role: 'assistant',
        author: 'Dorn the Wanderer',
        member_id: 'pm2',
        text: 'Dorn pushes his chair back and rests a hand on his pack. "Say the word and I will walk down those stairs with you."',
        origin: 'party',
        meta: { phase: 'party', job_id: 'job-seed-2' },
        turn_ordinal: 2,
      }),
    ],
    images: [
      {
        id: 'img1',
        short_id: 'tavern-1',
        tags: ['tavern', 'night'],
        position: 8000,
        anchor_turn_id: 'r3',
        variant_of: '',
        status: 'ready',
        origin: 'scene',
        prompt: 'The Ember Tavern interior at night, rain streaking the windows, firelight across old oak tables',
        negative: 'blurry, lowres, watermark',
        focus: 'Mara behind the bar',
        width: 512,
        height: 512,
        seed: 42,
        steps: 20,
        cfg: 7,
        provider: 'openai',
        model: 'mock-image',
        mime: 'image/png',
        error: '',
        created_at: ts(),
        updated_at: ts(),
        revision: 1,
        _bytes: Buffer.from(pngBytes),
      },
    ],
    party: {
      user: { name: 'The Traveller', character_id: '' },
      members: [
        {
          id: 'pm1',
          name: 'Mara Vell',
          character_id: 'ch1',
          enabled: true,
          present: true,
          trigger_mode: 'sticky',
          triggers: ['keyword:tavern'],
          match_turns: 1,
          fuzzy: true,
          word_order: 'any_order',
          cooldown: 0,
          connection_id: '',
          overrides: {},
          created_at: ts(),
          updated_at: ts(),
          revision: 1,
        },
        {
          id: 'pm2',
          name: 'Dorn the Wanderer',
          character_id: 'ch2',
          enabled: true,
          present: true,
          trigger_mode: 'normal',
          triggers: ['keyword:tavern'],
          match_turns: 1,
          fuzzy: true,
          word_order: 'any_order',
          cooldown: 0,
          connection_id: '',
          overrides: {},
          created_at: ts(),
          updated_at: ts(),
          revision: 1,
        },
      ],
      order: 'roster',
      response_mode: 'parallel',
      universe_reaction: 'grouped',
      created_at: ts(),
      updated_at: ts(),
      revision: 1,
    },
    starred: [
      mkNote({
        id: 'sn1',
        entry_id: 'cen1',
        book_scope: 'chat',
        position: 0,
        enabled: true,
        comment: 'Always keep this detail in view when the cellar comes up.',
        title: 'The Silver Key',
        text: 'Always keep this detail in view when the cellar comes up.',
      }),
    ],
    entries: [
      {
        id: 'cen1',
        key: 'The Silver Key',
        position: 0,
        spec: {
          description: 'Always keep this detail in view when the cellar comes up.',
          enabled: true,
          transient: true,
          ignore_budget: true,
        },
        created_at: ts(),
        updated_at: ts(),
        revision: 1,
      },
    ],
    extensionRecords: [
      {
        ext_uid: 'demo.stats',
        namespace: 'stats',
        entry: 'hero',
        value: { hp: 12, mood: 'wary' },
        revision: 1,
        created_at: ts(),
        updated_at: ts(),
      },
    ],
  };

  const c2 = {
    id: 'c2',
    name: 'Docking Bay Check-in',
    created_at: ts(),
    updated_at: ts(),
    revision: 1,
    settings: {
      values: {
        universe_id: 'u2',
        scenario: 'Docking Bay 7',
        connection_id: 'conn2',
        'promptbook.refs': [],
        greetings: [g3Text],
        greeting_index: 0,
      },
      revision: 1,
      updated_at: ts(),
    },
    rows: [
      mkRow('r9', 0, {
        role: 'assistant',
        author: 'Starfall Station',
        text: g3Text,
        origin: 'greeting',
        meta: { phase: 'greeting' },
        turn_ordinal: 0,
      }),
    ],
    images: [],
    party: {
      user: { name: 'The Traveller', character_id: '' },
      members: [],
      order: 'roster',
      response_mode: 'parallel',
      universe_reaction: 'off',
      created_at: ts(),
      updated_at: ts(),
      revision: 1,
    },
    starred: [],
    entries: [],
    extensionRecords: [],
  };

  // Long-history virtualized smoke seed (62 turns: greeting + 61 user/assistant pairs).
  const c3Rows = [];
  let c3Position = 0;
  const pushC3Row = (fields) => {
    c3Rows.push(mkRow(`lr${c3Rows.length + 1}`, c3Position, fields));
    c3Position += 1000;
    return c3Rows[c3Rows.length - 1];
  };
  pushC3Row({
    role: 'assistant',
    author: 'The Archivist',
    text: 'The long archive opens to a quiet reading room with rows of ledgers.',
    origin: 'greeting',
    meta: { phase: 'greeting' },
    turn_ordinal: 0,
  });
  for (let turn = 1; turn <= 61; turn += 1) {
    const userRow = pushC3Row({
      role: 'user',
      author: 'The Traveller',
      text: `Long archive turn ${turn}: I open the ledger to entry ${turn}.`,
      meta: {},
      turn_ordinal: turn,
    });
    pushC3Row({
      parent: userRow.id,
      role: 'assistant',
      author: 'Assistant',
      text: `The archivist turns to entry ${turn} and marks the margin with a careful stroke.`,
      meta: { phase: 'reply', job_id: `job-long-${turn}` },
      turn_ordinal: turn,
    });
  }
  const c3 = {
    id: 'c3',
    name: 'The Long Archive',
    created_at: ts(),
    updated_at: ts(),
    revision: 1,
    settings: {
      values: {
        universe_id: 'u1',
        scenario: 'A Rainy Evening',
        connection_id: 'conn1',
        'promptbook.refs': [],
        greetings: [g1Text, g2Text],
        greeting_index: 0,
      },
      revision: 1,
      updated_at: ts(),
    },
    rows: c3Rows,
    images: [],
    party: {
      user: { name: 'The Traveller', character_id: '' },
      members: [],
      order: 'roster',
      response_mode: 'parallel',
      universe_reaction: 'off',
      created_at: ts(),
      updated_at: ts(),
      revision: 1,
    },
    starred: [],
    entries: [],
    extensionRecords: [],
  };

  // --- Shared files / library templates --------------------------------------
  const starterBundle = JSON.stringify({
    format: 'chronicles-decree',
    version: 1,
    kind: 'universe',
    items: [
      {
        name: 'starter-isle',
        data: {
          instructions: [{ name: 'Setting', instructions: 'A small tropical island ready for adventure.' }],
        },
      },
    ],
  });
  const profileQuickReplies = JSON.stringify({
    items: [{ name: 'Greeting', shortcut: '/hello', text: 'Hello there!', category: 'social' }],
  });
  const sharing = {
    public: new Map([
      [
        'starter-universe.json',
        { content: Buffer.from(starterBundle, 'utf8'), modified_at: ts() },
      ],
    ]),
    profile: new Map([
      ['my-quick-replies.json', { content: Buffer.from(profileQuickReplies, 'utf8'), modified_at: ts() }],
    ]),
  };
  const templates = {
    universes: JSON.parse(JSON.stringify(defaultsSnapshot.templates?.universes ?? [])),
    characters: JSON.parse(JSON.stringify(defaultsSnapshot.templates?.characters ?? [])),
    lorebooks: JSON.parse(JSON.stringify(defaultsSnapshot.templates?.lorebooks ?? [])),
    warnings: [],
  };

  // --- UI-state datastore -----------------------------------------------------
  const uiState = {
    rows: new Map(), // key string -> { namespace,key,scope,revision,schema_version,updated_at,bytes,value }
    feed: [], // { seq, op, ui, namespace, key, scope, revision, created_at }
    seq: 0,
    subscribers: new Set(),
    retention: 2048,
  };

  const accounts = emptyAccounts ? [] : [userAdmin, userGuest];
  if (!emptyAccounts) {
    const profileErr = validateProfileValues(profile.values, { connections });
    if (profileErr) throw new Error(`mock-state: seeded profile config invalid: ${profileErr}`);
  }

  return {
    clockMs: Math.max(Date.now() + 1000, BASE + (t + 10) * 1000),
    accounts,
    sessions: [],
    authTokens: new Map(),
    authThrottle: new Map(),
    signingKeys,
    activeSigningKeyId: 'key1',
    invitations: [],
    audit,
    // Folders under themes/, as the server finds them.
    uis: [{ id: 'my-ui' }, { id: 'nuxtui' }, { id: 'old-copy', problem: 'address' }],
    systemConfig: { values: {}, revision: 0, updated_at: ts() },
    publicLinks: [],
    syscontrol,
    pendingRestore: null,
    favorites: {},
    backups,
    secrets,
    chatgpt: { signIns: [], attempt: null },
    apis: fresh ? [] : apis,
    connections: fresh ? [] : connections,
    models,
    profile,
    defaults,
    defaultsValues,
    guided,
    universes,
    characters,
    lorebooks,
    lorebookEntries,
    promptbook,
    quickReplies,
    media,
    chats: { c1, c2, c3 },
    sharing,
    templates,
    // The profile is new until somebody chose what it starts with.
    starterChosen: !fresh,
    uiState,
    actions: {},
    jobs: {},
    idempotency: {},
    activeByOwner: {},
    counters: {
      u: 2,
      ch: 2,
      lb: 2,
      le: 3,
      pb: 2,
      qr: 4,
      api: 1,
      conn: 3,
      c: 3,
      r: 9,
      img: 1,
      sn: 1,
      cb: 1,
      cen: 1,
      ga: 4,
      act: 0,
      job: 0,
      key: 1,
      aud: 1,
      inv: 0,
      acc: 1,
      bk: 1,
    },
  };
}

export let state = makeSeedState();

const resetHooks = [];

/** Register cleanup that runs against the previous state before a reset. */
export function registerResetHook(fn) {
  if (typeof fn === 'function') resetHooks.push(fn);
}

export function resetMockState(options = {}) {
  const previous = state;
  for (const hook of resetHooks) {
    try {
      hook(previous);
    } catch {
      // cleanup must never block a reset
    }
  }
  state = makeSeedState(options);
  if (options.long) lengthenNames(state);
  if (options.pictures) addPictures(state);
  return state;
}

/** A drawn landscape: enough to see the shape of a picture and tell two apart. */
export function drawnPicture(width, height, hue) {
  const ground = height * 0.68;
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
      `<defs><linearGradient id="s" x2="0" y2="1"><stop stop-color="hsl(${hue} 45% 22%)"/><stop offset="1" stop-color="hsl(${(hue + 40) % 360} 60% 62%)"/></linearGradient></defs>` +
      `<rect width="100%" height="100%" fill="url(#s)"/><circle cx="${width * 0.72}" cy="${height * 0.24}" r="${Math.min(width, height) * 0.09}" fill="hsl(45 90% 85%)"/>` +
      `<path d="M0 ${ground} L${width * 0.3} ${height * 0.4} L${width * 0.55} ${ground} L${width * 0.8} ${height * 0.5} L${width} ${ground} V${height} H0Z" fill="hsl(${hue} 35% 26%)"/>` +
      `<rect y="${ground}" width="100%" height="${height - ground}" fill="hsl(${hue} 30% 16%)"/></svg>`,
  );
}

/** Chat c1 with one picture in turn 1 and three (one in two versions) in turn 2. */
function addPictures(seed) {
  const chat = seed.chats.c1;
  const [base] = chat.images;
  const picture = (id, anchor, width, height, hue, prompt, variantOf = '') => ({
    ...base,
    id,
    short_id: id,
    position: 8000 + chat.images.length * 100,
    anchor_turn_id: anchor,
    variant_of: variantOf,
    prompt,
    width,
    height,
    mime: 'image/svg+xml',
    _bytes: drawnPicture(width, height, hue),
  });
  chat.images = [];
  for (const args of [
    ['pic-one', 'r2', 1216, 832, 220, 'The road to the Ember Tavern under a low moon'],
    ['pic-tall', 'r5', 832, 1216, 20, 'Dorn folding his map by the fire'],
    ['pic-wide', 'r5', 1536, 640, 150, 'The river bend, seen from the hill'],
    ['pic-square', 'r5', 1024, 1024, 290, 'The cellar door'],
    ['pic-square-2', 'r5', 1024, 1024, 340, 'The cellar door, ajar', 'pic-square'],
  ]) chat.images.push(picture(...args));
}

const LONG_NAME = ', as told by the lamplighters of the far northern harbour district';
const LONG_WORD = 'Donaudampfschifffahrtsgesellschaftskapitaen';

/** Names, titles and tags as long as people make them, for the layout check. */
function lengthenNames(seed) {
  // By list, so a name that something refers to by its text is changed in both places.
  const names = (list, ...keys) => {
    for (const item of list ?? []) {
      for (const key of keys) if (typeof item[key] === 'string') item[key] += LONG_NAME;
      if (Array.isArray(item.tags)) item.tags.push(LONG_WORD, 'a tag of several words');
    }
  };
  const lore = (list) => names(list, 'key');
  names(seed.universes, 'name', 'display_name');
  for (const { data } of seed.universes) {
    names(data?.instructions, 'name');
    names(data?.post_instructions, 'name');
    names(data?.scenarios, 'name');
    names(data?.characters, 'name');
    lore(data?.lorebook);
  }
  names(seed.characters, 'name', 'display_name');
  for (const { data } of seed.characters) lore(data?.entries);
  names(seed.lorebooks, 'name', 'display_name');
  for (const entries of Object.values(seed.lorebookEntries)) lore(entries);
  names(seed.promptbook, 'name');
  names(seed.quickReplies, 'name');
  for (const asset of [...seed.media.profile.music, ...seed.media.universe.u1]) names([asset], 'note');
  names(seed.connections, 'name');
  names(seed.models, 'name');
  const chats = Object.values(seed.chats);
  names(chats, 'name');
  for (const chat of chats) {
    if (chat.settings.values.scenario) chat.settings.values.scenario += LONG_NAME;
    names([chat.party?.user ?? {}], 'name');
    names(chat.party?.members, 'name');
    names(chat.starred, 'title');
    lore(chat.entries ?? []);
    if (chat.rows?.[0]) chat.rows[0].text += `\n\n${LONG_WORD.repeat(4)}`;
  }
}

/** Monotonic unix-ms timestamp for writes (strictly after any previous write). */
export function tick() {
  const now = Date.now();
  state.clockMs = Math.max(now, state.clockMs + 1);
  return state.clockMs;
}

/** Allocate a new id such as r10, c3, act1. */
export function allocId(prefix) {
  const next = (state.counters[prefix] ?? 0) + 1;
  state.counters[prefix] = next;
  return `${prefix}${next}`;
}
