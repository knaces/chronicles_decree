// The generation settings of a chat connection: what each is called, does and
// may be, and which of them a model gets. Keys are those of the stored options.

export interface NumberSetting {
  key: string;
  label: string;
  /** Inside a group whose title says the rest. */
  groupLabel?: string;
  help: string;
  min: number;
  max?: number;
  step: number;
  /** Where the first press of + or - starts: the value that changes nothing. */
  neutral: number;
}

const lines = (...parts: string[]): string => parts.join('\n\n');

const TEMPERATURE: NumberSetting = {
  key: 'temperature',
  label: 'Temperature',
  min: 0,
  max: 2,
  step: 0.05,
  neutral: 1,
  help: lines(
    'How freely words are chosen. Lower: predictable. Higher: more creative, incoherent when too high.',
    '1 = no effect. Claude takes at most 1; DeepSeek suggests 1.5 for creative writing.',
  ),
};
const TOP_P: NumberSetting = {
  key: 'top_p',
  label: 'Top P',
  min: 0,
  max: 1,
  step: 0.01,
  neutral: 1,
  help: lines(
    'Keeps the likeliest words until their chances add up to this share. Lower: safer. Higher: more variety.',
    '1 = off. Min P compares with the best word instead; one of the two is usually enough.',
  ),
};
const MIN_P: NumberSetting = {
  key: 'min_p',
  label: 'Min P',
  min: 0,
  max: 1,
  step: 0.01,
  neutral: 0,
  help: lines(
    'Drops words too unlikely next to the best one: 0.1 drops those under a tenth of its chance. Higher: safer. Lower: more variety.',
    '0 = off. The direction is the reverse of Top P.',
  ),
};
const TOP_K: NumberSetting = {
  key: 'top_k',
  label: 'Top K',
  min: 0,
  step: 1,
  neutral: 0,
  help: lines(
    'Keeps a fixed number of the likeliest words. Lower: safer, 1 always takes the best. Higher: more variety.',
    '0 = off. The others here adapt to how sure the model is; this one does not.',
  ),
};
const TOP_A: NumberSetting = {
  key: 'top_a',
  label: 'Top A',
  min: 0,
  max: 1,
  step: 0.01,
  neutral: 0,
  help: lines(
    'Like Min P, but much stricter where the model is sure and looser where it is not. Higher: safer. Lower: more variety.',
    '0 = off. Rarely needed beside Min P.',
  ),
};
const FREQUENCY: NumberSetting = {
  key: 'frequency_penalty',
  label: 'Frequency penalty',
  groupLabel: 'Frequency',
  min: -2,
  max: 2,
  step: 0.05,
  neutral: 0,
  help: lines(
    'Counts total uses of each word. Nudges away from repetitive words.',
    'Higher: stronger. 0 = off. Below 0: more repeating.',
  ),
};
const PRESENCE: NumberSetting = {
  key: 'presence_penalty',
  label: 'Presence penalty',
  groupLabel: 'Presence',
  min: -2,
  max: 2,
  step: 0.05,
  neutral: 0,
  help: lines(
    'Counts unique words. Nudges towards new words and topics.',
    'Higher: stronger. 0 = off. Below 0: stays with the same words.',
  ),
};
const REPETITION: NumberSetting = {
  key: 'repetition_penalty',
  label: 'Repetition penalty',
  groupLabel: 'Repetition',
  min: 0,
  max: 2,
  step: 0.01,
  neutral: 1,
  help: lines(
    'Weakens all words already used, usually including the prompt. Blunter than the other two.',
    'Higher: stronger, breaks sentences when too high; KoboldCpp suggests 1.1. 1 = off. Below 1: more repeating.',
  ),
};

/** Settings that belong together stay on one row, in this order. */
export const SAMPLING: NumberSetting[][] = [[TEMPERATURE], [TOP_P, MIN_P], [TOP_K, TOP_A]];
export const PENALTIES: NumberSetting[] = [FREQUENCY, PRESENCE, REPETITION];
export const SEED: NumberSetting = {
  key: 'seed',
  label: 'Seed',
  min: 0,
  step: 1,
  neutral: 0,
  help: lines(
    'The same seed, prompt and settings give nearly the same reply again, where the service supports it.',
    'Empty = every reply differs.',
  ),
};
export const STOP_HELP = lines(
  'The reply ends where the model writes one of these texts. Enter adds one; \\n is a line break.',
  'None = off. Some services take at most four.',
);
export const EFFORT_HELP = lines(
  'How long the model thinks before it answers. Higher: slower and dearer.',
  'Off asks for no thinking, which some models cannot do. Model default sends nothing.',
);
export const SHOW_THINKING_HELP = lines(
  'Whether the thinking is sent along for you to read.',
  'Leaving it out only hides it: it still happens and is still paid for. To stop it, set the effort to Off.',
);

const NUMBERS = [...SAMPLING.flat(), ...PENALTIES, SEED];
/** Every setting that has a field in this section. */
export const GENERATION_KEYS = [...NUMBERS.map(({ key }) => key), 'stop', 'reasoning_effort', 'include_reasoning'];

export const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
export const effortLabel = (level: string): string => (level === 'none' ? 'Off' : level);

type Options = Record<string, unknown>;

/** Whether a model takes a setting; `known` is null when nobody says. */
export function takes(known: readonly string[] | null, key: string): boolean {
  return known === null || known.includes(key);
}

/** One set before stays visible, so it can be changed. */
export function showsSetting(known: readonly string[] | null, options: Options, key: string): boolean {
  return takes(known, key) || options[key] !== undefined;
}

/** What a closed section says. */
export function generationSummary(options: Options): string {
  const parts = NUMBERS.filter(({ key }) => typeof options[key] === 'number').map(
    ({ key, label }) => `${label} ${String(options[key])}`,
  );
  if (Array.isArray(options.stop) && options.stop.length > 0) parts.push('Stop sequences');
  if (typeof options.reasoning_effort === 'string') parts.push(`Reasoning ${effortLabel(options.reasoning_effort)}`);
  if (typeof options.include_reasoning === 'boolean') {
    parts.push(options.include_reasoning ? 'Thinking text asked for' : 'Thinking text left out');
  }
  return parts.join(', ') || "Provider's defaults";
}
