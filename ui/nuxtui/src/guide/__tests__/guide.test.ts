// @vitest-environment node
// The texts of the guide: every link leads somewhere, and every place that
// links to the guide names a topic that is there. That the places really open
// is followed in a browser by tests/smoke.spec.ts.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONNECTIONS_TABS, LIBRARY_KINDS, SERVER_TABS, SETTINGS_TABS } from '@/app/guards';
import { icons } from '@/design/icons';
import { panelSurfaces } from '@/surfaces/registry';
import { GLOSSARY, parseGuide, searchGuide, slug } from '../content';
import type { GuideFiles } from '../content';
import { parseGuideLink } from '../links';
import type { GuideJump } from '../links';

const TEXTS = 'src/guide/en';
const files: GuideFiles = Object.fromEntries(
  readdirSync(TEXTS).filter((name) => name.endsWith('.md')).map((name) => [`./${name}`, readFileSync(join(TEXTS, name), 'utf8')]),
);
const guide = parseGuide(files);
const topics = [...guide.topics.values()];

const TABS: Record<string, readonly string[]> = {
  settings: SETTINGS_TABS,
  connections: CONNECTIONS_TABS,
  server: SERVER_TABS,
  library: LIBRARY_KINDS,
};
const CHAT_PAGES = ['settings', 'lorebooks'];
const CHAT_SETTINGS_TABS = ['general', 'prompts', 'history', 'images', 'speech', 'regex'];

const sources = readdirSync('src', { recursive: true, encoding: 'utf8' })
  .filter((file) => /\.(vue|ts)$/.test(file) && !file.includes('__tests__'))
  .map((file) => [file, readFileSync(join('src', file), 'utf8')] as const);
const code = sources.map(([, text]) => text).join('\n');

const hasSection = (name: string): boolean =>
  [`title="${name}"`, `name="${name}"`, `section: '${name}'`, `title: '${name}'`].some((text) => code.includes(text));

function deadJump(jump: GuideJump): string {
  if (jump.kind === 'do') return '';
  if (jump.kind === 'panel') {
    if (!panelSurfaces().some((surface) => surface.id === jump.surface)) return 'no such panel';
    return !jump.section || hasSection(jump.section) ? '' : 'no such section';
  }
  const url = new URL(jump.kind === 'page' ? jump.path : `/chat/${jump.page}`, 'http://app');
  const [area = '', tab = '', ...more] = url.pathname.split('/').filter(Boolean);
  if (jump.kind === 'page' ? !TABS[area]?.includes(tab) || more.length > 0 : !CHAT_PAGES.includes(tab)) return 'no such page';
  for (const [key, value] of url.searchParams) {
    if (key === 'section' ? !hasSection(value) : key === 'field' ? !code.includes(`'${value}'`) : key !== 'tab' || !CHAT_SETTINGS_TABS.includes(value)) {
      return `no such ${key}`;
    }
  }
  return '';
}

/** Why a link is dead; empty when it is not. */
function dead(href: string): string {
  const to = parseGuideLink(href);
  if (!to) return 'not a link the guide knows';
  if (to.kind === 'term') return guide.terms.some((term) => term.id === to.id) ? '' : 'no such term';
  if (to.kind === 'topic') {
    if (to.topic === GLOSSARY) return '';
    const topic = guide.topics.get(to.topic);
    if (!topic) return 'no such topic';
    return !to.part || topic.parts.some((part) => part.id === to.part) ? '' : 'no such part';
  }
  if (to.kind === 'jump') return deadJump(to.jump);
  // A page of this repository can be looked up.
  const [, page] = /^https:\/\/github\.com\/[^/]+\/[^/]+\/blob\/main\/([^#]+)/.exec(to.href) ?? [];
  return !page || existsSync(join('../..', page)) ? '' : 'no such file in the repository';
}

describe('the texts of the guide', () => {
  it('has no dead link', () => {
    const found = Object.entries(files).flatMap(([file, text]) =>
      [...text.matchAll(/\]\(([^)]+)\)/g)].map(([, href = '']) => [file, href, dead(href)]).filter(([, , why]) => why),
    );
    expect(found).toEqual([]);
  });

  it('finds the kinds of dead links', () => {
    for (const href of ['app:/settings/nowhere', 'app:panel/chat.nowhere', 'app:chat/nowhere', 'app:do/nothing',
      'app:/settings/scroll?section=Nowhere', 'nowhere.md', 'context.md#nowhere', 'glossary.md#nowhere', 'nowhere']) {
      expect(dead(href), href).not.toBe('');
    }
  });

  it('lists every topic once, under its own title, with an icon', () => {
    const listed = guide.groups.flatMap((group) => group.topics.map((topic) => topic.id));
    expect([...listed].sort()).toEqual([...guide.topics.keys()].sort());
    for (const topic of topics) {
      expect(files['./README.md'], topic.id).toContain(`[${topic.title}](${topic.id}.md)`);
      expect(icons, topic.id).toHaveProperty(topic.icon);
      expect(topic.short, topic.id).not.toBe('');
    }
  });

  it('has a text and a name of its own for every part and term', () => {
    for (const { id, parts } of [...topics, { id: GLOSSARY, parts: guide.terms }]) {
      expect(new Set(parts.map((part) => part.id)).size, id).toBe(parts.length);
      expect(parts.filter((part) => !part.text).map((part) => part.id), id).toEqual([]);
    }
  });

  it('is only linked to by topics and parts that exist', () => {
    const found = sources.flatMap(([file, text]) =>
      [...text.matchAll(/(?<![:\w-])guide="([^"]+)"|openGuide\('([^']+)'(?:, '([^']+)')?/g)].map(([, link, topic, part]) => {
        const [id, inTopic] = link ? link.split('#') : [topic, part];
        return [file, dead(`${id}.md${inTopic ? `#${inTopic}` : ''}`)];
      }),
    );
    expect(found.length).toBeGreaterThan(5);
    expect(found.filter(([, why]) => why)).toEqual([]);
  });
});

describe('searching the guide', () => {
  const small = parseGuide({
    './README.md': '# Guide\n\n## Start\n\n- [Lore](lore.md): x\n- [Money](money.md): x\n',
    './lore.md': '<!-- icon: book -->\n<!-- words: world info -->\n# Lore\n\nFacts of the world.\n\n## Why not?\nBecause of the **budget**.\n',
    './money.md': '# Money\n\nWhat it costs.\n',
    './glossary.md': '# Glossary\n\n## Token\nPiece of a word.\n\n## Budget\nRoom for lore.\n',
  });

  it('reads groups, notes and parts', () => {
    expect(small.groups.map((group) => [group.title, group.topics.map((topic) => topic.id)])).toEqual([['Start', ['lore', 'money']]]);
    expect(small.topics.get('lore')).toMatchObject({ icon: 'book', words: 'world info', short: 'Facts of the world.', parts: [{ id: 'why-not' }] });
    expect(small.terms.map((term) => term.title)).toEqual(['Budget', 'Token']);
    expect(slug('It says "Context full"')).toBe('it-says-context-full');
  });

  it('puts the term with that name first, then topics, and names the part', () => {
    const hits = searchGuide(small, 'budget');
    expect(hits.map((hit) => [hit.topic, hit.part])).toEqual([[GLOSSARY, 'budget'], ['lore', 'why-not']]);
    expect(hits[1]).toMatchObject({ within: 'Why not?', snippet: 'Because of the budget.' });
  });

  it('finds a topic by other words for it, and nothing without a word', () => {
    expect(searchGuide(small, 'World INFO').map((hit) => hit.topic)).toEqual(['lore']);
    expect(searchGuide(small, '  ')).toEqual([]);
    expect(searchGuide(small, 'dragon')).toEqual([]);
  });
});
