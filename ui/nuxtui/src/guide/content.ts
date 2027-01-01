// The guide's texts: Markdown files that also read well on GitHub. A folder is
// one language. `README.md` is the index (groups and order), `glossary.md` the
// terms, every other file a topic: a title, a short answer, and `##` parts that
// the app shows closed. How to write one: ddecr_uibehaviour.23.

export const GLOSSARY = 'glossary';

export interface GuidePart {
  id: string;
  title: string;
  text: string;
}

export interface GuideTopic {
  id: string;
  title: string;
  /** Name in the icon registry. */
  icon: string;
  /** Other words people search for. */
  words: string;
  short: string;
  parts: GuidePart[];
}

export interface GuideGroup {
  title: string;
  topics: GuideTopic[];
}

export interface Guide {
  groups: GuideGroup[];
  topics: Map<string, GuideTopic>;
  /** By name, A to Z. */
  terms: GuidePart[];
}

export type GuideFiles = Record<string, string>;

/** The anchor GitHub gives a heading. */
export function slug(heading: string): string {
  return heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .trim()
    .replace(/\s/g, '-');
}

function parse(id: string, raw: string): GuideTopic {
  const notes = new Map<string, string>();
  const text = raw
    .replace(/\r\n/g, '\n')
    .replace(/^<!--\s*(\w+):\s*(.*?)\s*-->\n?/gm, (_all, key: string, value: string) => {
      notes.set(key, value);
      return '';
    });
  const [head = '', ...rest] = text.split(/^## /m);
  const title = /^# (.+)$/m.exec(head)?.[1]?.trim() ?? '';
  return {
    id,
    title,
    icon: notes.get('icon') ?? '',
    words: notes.get('words') ?? '',
    short: head.replace(/^# .+$/m, '').trim(),
    parts: rest.map((part) => {
      const [heading = '', ...lines] = part.split('\n');
      return { id: slug(heading), title: heading.trim(), text: lines.join('\n').trim() };
    }),
  };
}

export function parseGuide(files: GuideFiles): Guide {
  const topics = new Map<string, GuideTopic>();
  for (const [path, raw] of Object.entries(files)) {
    const id = path.replace(/^.*\//, '').replace(/\.md$/, '');
    topics.set(id, parse(id, raw));
  }
  const index = topics.get('README');
  const glossary = topics.get(GLOSSARY);
  topics.delete('README');
  topics.delete(GLOSSARY);
  return {
    topics,
    groups: (index?.parts ?? []).map(({ title, text }) => ({
      title,
      topics: [...text.matchAll(/\]\(([\w-]+)\.md\)/g)].flatMap(([, id = '']) => topics.get(id) ?? []),
    })).filter((group) => group.topics.length > 0),
    terms: [...(glossary?.parts ?? [])].sort((a, b) => a.title.localeCompare(b.title)),
  };
}

const LANGUAGES = { en: () => import('./en') };
let loaded: Promise<Guide> | null = null;

/** Loaded once, when the guide is first opened. */
export function loadGuide(): Promise<Guide> {
  loaded ??= LANGUAGES.en().then(
    (files) => parseGuide(files.default),
    (error: unknown) => {
      loaded = null;
      throw error;
    },
  );
  return loaded;
}

/** Text without Markdown, for searching and snippets. */
export function plain(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(?:[-*]|\d+\.)\s+/gm, '')
    .replace(/[*`_]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface GuideHit {
  topic: string;
  part?: string;
  title: string;
  /** Title of the part it was found in. */
  within?: string;
  snippet: string;
  icon: string;
  /** Lower is better. */
  rank: number;
}

const SNIPPET = 110;

function snippet(text: string, words: string[]): string {
  const all = plain(text);
  const found = words.map((word) => all.toLowerCase().indexOf(word)).filter((at) => at >= 0);
  const first = found.length ? Math.min(...found) : 0;
  const from = first < SNIPPET / 2 ? 0 : all.lastIndexOf(' ', first - SNIPPET / 3) + 1;
  const cut = all.slice(from, from + SNIPPET);
  return `${from > 0 ? '... ' : ''}${cut}${from + SNIPPET < all.length ? ' ...' : ''}`;
}

/** Topics and terms that hold every word, best first; one hit per topic. */
export function searchGuide(guide: Guide, query: string): GuideHit[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const holds = (...texts: string[]): boolean => {
    const all = texts.join(' ').toLowerCase();
    return words.every((word) => all.includes(word));
  };
  const hits: GuideHit[] = [];
  for (const term of guide.terms) {
    const named = holds(term.title);
    if (!named && !holds(term.title, plain(term.text))) continue;
    const exact = term.title.toLowerCase() === words.join(' ');
    hits.push({
      topic: GLOSSARY, part: term.id, title: term.title, snippet: plain(term.text), icon: 'book',
      rank: exact ? 0 : named ? 2 : 6,
    });
  }
  for (const topic of guide.groups.flatMap((group) => group.topics)) {
    const base = { topic: topic.id, title: topic.title, icon: topic.icon };
    const inTitle = holds(topic.title);
    const about = holds(topic.title, topic.words);
    const part = topic.parts.find((one) => holds(one.title)) ?? topic.parts.find((one) => holds(one.title, plain(one.text)));
    if (inTitle || holds(topic.title, plain(topic.short))) {
      hits.push({ ...base, snippet: snippet(topic.short, words), rank: inTitle ? 1 : 3 });
    } else if (part) {
      const rank = about ? 3 : holds(part.title) ? 4 : 5;
      hits.push({ ...base, part: part.id, within: part.title, snippet: snippet(part.text, words), rank });
    } else if (about) {
      hits.push({ ...base, snippet: snippet(topic.short, words), rank: 3 });
    } else if (holds(topic.title, topic.words, plain(topic.short), ...topic.parts.flatMap((one) => [one.title, plain(one.text)]))) {
      hits.push({ ...base, snippet: snippet(topic.short, words), rank: 7 });
    }
  }
  return hits.sort((a, b) => a.rank - b.rank);
}
