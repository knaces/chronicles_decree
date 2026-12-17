// Seeded in-memory state for the dev-only mock API (ui/default/scripts).
// Tooling only: never imported by src/. Shapes follow the server HTTP
// contract (snake_case, int64 unix-ms timestamps, integer revisions).

import { makePngBuffer, deepMerge } from './mock-util.mjs';

function makeSeedState() {
  const BASE = Date.now() - 6 * 3600 * 1000;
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
    endpoint: 'http://127.0.0.1:8765',
    liveness: false,
    managed: false,
    python: 'python',
    ready: false,
    restarts: 0,
    running: false,
    script: 'companion/server.py',
    state: 'stopped',
  };
  const syscontrol = {
    started_at: ts(),
    version: '0.1.0-mock',
    listen: '127.0.0.1:8787',
    restart_reasons: [],
    restart_required: false,
    companion,
    compression: { enabled: false, provider: '', ready: false },
  };
  const backupManifest = {
    format: 'chronicles-backup',
    version: 1,
    created_at: ts(),
    files: [
      { path: 'system.db', size: 40960, sha256: 'a'.repeat(64) },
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
    cache_hints: {},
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
  const models = [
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

  // --- Profile defaults / config ---------------------------------------------
  const defaultsValues = {
    generation: { temperature: 0.8, top_p: 0.95, max_tokens: 512, reasoning: false },
    party: {
      default_members: [],
      response_mode: 'individual',
      order: 'roster',
      universe_reaction: 'grouped',
      max_members: 4,
    },
    image: {
      style: 'painterly fantasy',
      focus: 'character and mood',
      prompt_template: '{style} scene: {summary}',
      negative_prompt: 'blurry, lowres, watermark',
      width: 512,
      height: 512,
      steps: 20,
      cfg: 7,
      connection_id: '',
    },
    history: { main_turns: 200, older_turns: 100, main_images: 50, older_images: 50 },
    scroll: {
      lore_budget: 1200,
      lore_percent: 0.25,
      transient_percent: 0.1,
      recent_rounds: 12,
      grouping: 'full_round',
      party_grouping: 'rows',
      rebuild_turns: 5,
      ttl_secs: 3600,
      death_secs: 86400,
      compression: 'auto',
    },
    compression: {
      enabled: false,
      profile: 'balanced',
      rate: 'balanced',
      keep_turns: 0,
      min_chars: 0,
      chunk_size: 0,
      chunk_overlap: 0,
      model: '',
      quantize: false,
      use_server: false,
      server_profile: '',
      server_rate: '',
    },
    prompting: {
      regex: { request: [], response: [] },
      promptbook: [],
    },
    guided: { connection_id: '' },
    chat_defaults: { promptbook_refs: [] },
  };
  const defaults = {
    catalog_version: '2026.12.1',
    configs: [
      {
        id: 'app',
        version: '1.0',
        scope: 'application',
        source: 'shipped',
        schema: { type: 'object' },
        values: {
          server: { listen: '127.0.0.1:8787' },
          auth: { mode: 'single' },
          http: { max_body_bytes: 67108864 },
        },
      },
      {
        id: 'profile',
        version: '4.0',
        scope: 'profile',
        source: 'shipped',
        schema: { type: 'object' },
        values: defaultsValues,
      },
    ],
    defines: [
      { path: 'guided/universe.jsonc', format: 'jsonc' },
      { path: 'guided/scenario.jsonc', format: 'jsonc' },
      { path: 'guided/greeting.jsonc', format: 'jsonc' },
      { path: 'guided/character.jsonc', format: 'jsonc' },
      { path: 'promptbook.jsonc', format: 'jsonc' },
    ],
    skipped: false,
    skippedAt: 0,
  };
  const profileOverrides = {
    generation: { temperature: 0.75 },
    image: { style: 'warm painterly fantasy', connection_id: 'conn3' },
    guided: { connection_id: 'conn2' },
    prompting: {
      regex: {
        request: [],
        response: [
          {
            name: 'image_tag',
            find: '<image>(.*?)</image>',
            replace: '/image $1',
            flags: 'g',
            targets: ['text'],
          },
        ],
      },
    },
  };
  const profile = {
    values: deepMerge(defaultsValues, profileOverrides),
    revision: 1,
    updated_at: ts(),
  };

  // --- Guided catalog --------------------------------------------------------
  const guided = {
    catalog_version: 'mock-guided-1',
    scopes: [
      {
        kind: 'universe',
        label: 'Universe',
        description: 'Generate a universe card shell with instruction sets, scenarios, greetings and cast.',
        next_kinds: ['scenario', 'greeting'],
      },
      {
        kind: 'scenario',
        label: 'Scenario',
        description: 'Generate a scenario overlay with instructions and greetings.',
        next_kinds: ['greeting'],
      },
      {
        kind: 'greeting',
        label: 'Greeting',
        description: 'Generate a vivid opening greeting variant.',
        next_kinds: [],
      },
      {
        kind: 'character',
        label: 'Character',
        description: 'Generate a reusable character sheet with example dialogue and lore entries.',
        next_kinds: [],
      },
    ],
    templates: {
      universe:
        'Design a universe card with a name, description, instruction sets, one scenario with greetings, and a small cast.\nBrief: {{BRIEF}}',
      scenario: 'Design a scenario overlay with instruction sets and two greetings.\nBrief: {{BRIEF}}',
      greeting: 'Write a vivid opening greeting in second person.\nBrief: {{BRIEF}}',
      character:
        'Create a character sheet with name, description, personality, example dialogue and one lore entry.\nBrief: {{BRIEF}}',
    },
    schemas: {
      universe: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          description: { type: 'string' },
          scenarios: { type: 'array' },
        },
        required: ['name', 'description'],
      },
      scenario: {
        type: 'object',
        properties: { name: { type: 'string' }, instruction: { type: 'string' }, greetings: { type: 'array' } },
        required: ['name', 'instruction'],
      },
      greeting: {
        type: 'object',
        properties: { text: { type: 'string' } },
        required: ['text'],
      },
      character: {
        type: 'object',
        properties: { name: { type: 'string' }, description: { type: 'string' } },
        required: ['name'],
      },
    },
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
        columns: ['hp', 'mood'],
        display: { table: true, title_field: 'mood' },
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
    display: { table: true },
    surfaces: ['user', 'universe'],
    prompt: { enabled: true, order: 10, section: 'volatile_tail' },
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
      name: 'ember-tavern',
      display_name: 'The Ember Tavern',
      description:
        'A cozy fantasy tavern on the old trade road, full of rain, firelight, and a cellar nobody talks about.',
      instruction_sets: [],
      data: {
        instructions: [
          {
            name: 'Setting',
            instructions:
              'You narrate a cozy fantasy tavern story in second person. Ground every reply in the senses: firelight, rain, old wood, and the people in the room.',
            scope: ['user', 'party', 'universe'],
            default_toggle: true,
            enabled: true,
            order: 0,
          },
          {
            name: 'Voice',
            instructions:
              "Write vivid, restrained prose. Let NPCs speak in their own voices and never decide the player character's actions for them.",
            scope: ['user', 'party', 'universe'],
            default_toggle: true,
            enabled: true,
            order: 1,
          },
        ],
        post_instructions: [
          {
            name: 'Style Lock',
            instructions: 'Keep replies under 200 words and end on a concrete image or a small hook.',
            scope: ['user'],
            enabled: true,
            order: 0,
          },
        ],
        example:
          'Mara slides a warm cup across the bar. "Storm\'s getting worse. You picked a good night to stay in."',
        scenarios: [
          {
            name: 'A Rainy Evening',
            description: 'A storm has driven travelers into the Ember Tavern for the night.',
            instruction:
              'The storm keeps everyone indoors. The silver key and the cellar door are rumors that grow louder as the night deepens.',
            post_instruction: '',
            greetings: [g1Text, g2Text],
            image_style: 'warm painterly tavern interior',
            scope: ['user', 'party', 'universe'],
            order: 0,
            enabled: true,
          },
          {
            name: 'The Cellar Door',
            description: 'The tavern has emptied and the cellar door will not stay shut.',
            instruction:
              'Keep the mystery quiet and practical. The cellar is dark, cold, and older than the tavern above it.',
            post_instruction: '',
            greetings: [
              'A cold draft slips from beneath the cellar door and the lamp above the bar flickers once.',
            ],
            image_style: 'dim candlelit cellar stair',
            scope: ['user', 'party', 'universe'],
            order: 1,
            enabled: true,
          },
        ],
        cast: [
          {
            key: 'mara',
            name: 'Mara Vell',
            role: 'Innkeeper',
            personality: 'Practical, warm, and quietly watchful.',
            example: '"Storm\'s getting worse. You picked a good night to stay in."',
            description: { content: 'Innkeeper of the Ember Tavern, steady-handed and sharper than she lets on.' },
            notes: { content: 'Keeps a ring of old keys beneath the bar.' },
            tags: ['npc', 'innkeeper'],
          },
          {
            key: 'dorn',
            name: 'Dorn the Wanderer',
            role: 'Traveler',
            personality: 'Cautious, dry-humored, patient.',
            example: '"I have seen a key like that before, and I would not follow it underground alone."',
            description: { content: 'A weathered mapmaker who has walked the river road for twenty years.' },
            notes: { content: 'Carries a map of the river bend with one spot marked in red ink.' },
            tags: ['npc', 'traveler'],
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
        tags: [],
        party_example: '',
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
      name: 'starfall-station',
      display_name: 'Starfall Station',
      description:
        'A derelict orbital station on the edge of a collapsing nebula, held together by a patient synthetic caretaker.',
      data: {
        instructions: [
          {
            name: 'Station Systems',
            instructions:
              'You narrate a tense science fiction survival story aboard Starfall Station. Keep technology plausible and pressure constant.',
            scope: ['user', 'party', 'universe'],
            default_toggle: true,
            enabled: true,
            order: 0,
          },
        ],
        post_instructions: [
          {
            name: 'Station Log',
            instructions: 'When danger rises, end the reply with a short station status line.',
            scope: ['user'],
            enabled: true,
            order: 0,
          },
        ],
        example:
          'The Keeper\'s voice comes from everywhere at once. "Docking Bay 7 has been sealed for eleven years. Please do not open the crate."',
        scenarios: [
          {
            name: 'Docking Bay 7',
            description: 'The airlock cycles open onto a silent cargo bay and one blinking beacon.',
            instruction: 'The bay is cold, dark, and full of sealed cargo. The station AI is helpful until it is not.',
            post_instruction: '',
            greetings: [g3Text],
            image_style: 'cold neon science fiction',
            scope: ['user', 'party', 'universe'],
            order: 0,
            enabled: true,
          },
        ],
        cast: [
          {
            key: 'keeper',
            name: 'Station Keeper',
            role: 'AI caretaker',
            personality: 'Polite, patient, softly insistent.',
            description: { content: 'A patient synthetic voice that speaks through the station speakers.' },
            notes: { content: 'Speaks through the station speakers.' },
            tags: ['ai'],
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
      name: 'mara-vell',
      display_name: 'Mara Vell',
      persona: false,
      data: {
        description: { content: 'Innkeeper of the Ember Tavern, steady-handed and sharper than she lets on.' },
        notes: { content: 'Keeps a ring of old keys beneath the bar. Knows the cellar secret.' },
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
      name: 'dorn-the-wanderer',
      display_name: 'Dorn the Wanderer',
      persona: false,
      data: {
        description: { content: 'A weathered mapmaker who has walked the river road for twenty years.' },
        notes: { content: 'Carries a map of the river bend with one spot marked in red ink.' },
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
      name: 'ember-tavern-lore',
      home: 'user',
      created_by: 'admin',
      version: '1.0',
      tags: ['demo', 'fantasy'],
      created_at: ts(),
      updated_at: ts(),
      revision: 1,
    },
    {
      id: 'lb2',
      name: 'wanderer-notes',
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
      name: 'Steady Breath',
      shortcut: '/steady',
      text: 'I pause and take a steadying breath before I act.',
      category: 'actions',
      position: 1,
      created_at: ts(),
      updated_at: ts(),
      revision: 1,
    },
    {
      id: 'qr3',
      name: 'Summarize',
      shortcut: '/summary-prompt',
      text: 'Summarize the story so far in a few concise bullet points.',
      category: 'meta',
      position: 2,
      created_at: ts(),
      updated_at: ts(),
      revision: 1,
    },
    {
      id: 'qr4',
      name: 'Nudge NPC',
      shortcut: '/nudge',
      text: 'A new patron looks up from their drink and watches the room.',
      category: 'actions',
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
    mime: 'image/png',
    size_bytes: pngBytes.length,
    tags,
    note,
    created_at: ts(),
    updated_at: ts(),
    revision: 1,
    _bytes: Buffer.from(pngBytes),
  });
  const media = {
    character: {
      ch1: [mkMediaAsset('ga3', ['portrait'], 'Mara behind the bar.')],
      ch2: [mkMediaAsset('ga4', ['portrait'], 'Dorn with his map.')],
    },
    universe: {
      u1: [mkMediaAsset('ga1', ['tavern', 'hero'], 'Tavern exterior at dusk.')],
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
    created_at: ts(),
    updated_at: ts(),
    revision: 1,
    _summary: '',
    _compressed_text: '',
    _compressed_at: 0,
    _compressed_model: '',
    _lease: null,
  });
  const mkNote = (over) => ({
    id: over.id,
    entry_id: over.entry_id,
    lorebook_id: over.lorebook_id,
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
        meta: { phase: 'universe', job_id: 'job-seed-2' },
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
          triggers: ['tavern'],
          toggles: {},
          toggle_state: {},
          last_spoke_turn: 1,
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
          triggers: ['tavern'],
          toggles: {},
          toggle_state: {},
          last_spoke_turn: 2,
          connection_id: '',
          overrides: {},
          created_at: ts(),
          updated_at: ts(),
          revision: 1,
        },
      ],
      order: 'roster',
      response_mode: 'individual',
      universe_reaction: 'grouped',
      created_at: ts(),
      updated_at: ts(),
      revision: 1,
    },
    starred: [
      mkNote({
        id: 'sn1',
        entry_id: 'cen1',
        lorebook_id: 'cb1',
        book_scope: 'chat',
        position: 0,
        enabled: true,
        comment: 'Always keep this detail in view when the cellar comes up.',
        title: 'The Silver Key',
        text: 'Always keep this detail in view when the cellar comes up.',
      }),
    ],
    lorebooks: [
      { id: 'cb1', name: 'Tavern Notes', created_at: ts(), updated_at: ts(), revision: 1 },
    ],
    entries: {
      cb1: [
        {
          id: 'cen1',
          book_id: 'cb1',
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
    },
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
      response_mode: 'individual',
      universe_reaction: 'off',
      created_at: ts(),
      updated_at: ts(),
      revision: 1,
    },
    starred: [],
    lorebooks: [],
    entries: {},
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
    universes: [
      { name: 'starter-isle', display_name: 'Starter Isle', imported: false },
      { name: 'starfall-outpost', display_name: 'Starfall Outpost', imported: false },
    ],
    characters: [
      { name: 'Tavern Keeper', display_name: 'Tavern Keeper', imported: false },
      { name: 'Wandering Scholar', display_name: 'Wandering Scholar', imported: false },
    ],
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

  return {
    clockMs: Math.max(Date.now() + 1000, BASE + (t + 10) * 1000),
    authMode: 'single',
    accounts: [userAdmin],
    sessions: [],
    signingKeys,
    activeSigningKeyId: 'key1',
    invitations: [],
    audit,
    systemConfig: { values: {}, revision: 0, updated_at: ts() },
    syscontrol,
    pendingRestore: null,
    backups,
    secrets,
    apis,
    connections,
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
    chats: { c1, c2 },
    sharing,
    templates,
    uiState,
    actions: {},
    jobs: {},
    idempotency: {},
    activeByOwner: {},
    leases: {},
    counters: {
      u: 2,
      ch: 2,
      lb: 2,
      le: 3,
      pb: 2,
      qr: 4,
      api: 1,
      conn: 3,
      c: 2,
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

export function resetMockState() {
  const previous = state;
  for (const hook of resetHooks) {
    try {
      hook(previous);
    } catch {
      // cleanup must never block a reset
    }
  }
  state = makeSeedState();
  return state;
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
