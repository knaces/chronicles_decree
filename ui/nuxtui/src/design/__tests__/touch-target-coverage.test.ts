// Deterministic source-level coverage for the WP15 touch-target recipe.
// Component render tests prove the touched controls keep their data hooks,
// ARIA, disabled state and click behavior; this test proves every P0/P1
// control carries a recipe class or existing >=44px size utility.
// Real 44px layout/pointer metrics depend on browser layout and are verified
// in the WP16.3 browser smoke.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC_ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)), 'src');
const TARGET_TOKENS = [
  'touch-target',
  'touch-square',
  'hit-target',
  'min-h-11',
  'min-w-11',
] as const;
type TargetToken = (typeof TARGET_TOKENS)[number];

interface OpeningTag {
  line: number;
  raw: string;
}

function source(file: string): string {
  return readFileSync(resolve(SRC_ROOT, file), 'utf8');
}

function openingTags(text: string): OpeningTag[] {
  const tags: OpeningTag[] = [];
  let index = 0;
  while (index < text.length) {
    if (text[index] !== '<' || !/[A-Za-z]/.test(text[index + 1] ?? '')) {
      index += 1;
      continue;
    }
    let end = index + 1;
    let quote: string | null = null;
    while (end < text.length) {
      const char = text[end];
      if (quote) {
        if (char === quote) quote = null;
        end += 1;
        continue;
      }
      if (char === '"' || char === "'") {
        quote = char;
        end += 1;
        continue;
      }
      if (char === '>') break;
      end += 1;
    }
    const raw = text.slice(index, end + 1);
    tags.push({ line: text.slice(0, index).split('\n').length, raw });
    index = end + 1;
  }
  return tags;
}

function tagsMatching(file: string, match: string | RegExp): OpeningTag[] {
  return openingTags(source(file)).filter((tag) =>
    typeof match === 'string' ? tag.raw.includes(match) : match.test(tag.raw),
  );
}

function buttonTags(file: string): OpeningTag[] {
  return openingTags(source(file)).filter((tag) => /^<(?:UButton|button)\b/.test(tag.raw));
}

function tokenPresent(tag: string, token: TargetToken): boolean {
  return new RegExp(`(?<![\\w-])${token}(?![\\w-])`).test(tag);
}

function expectTagTarget(file: string, tag: OpeningTag, tokens: readonly TargetToken[]): void {
  expect(
    tokens.some((token) => tokenPresent(tag.raw, token)),
    `${file}:${tag.line} expected one of ${tokens.join(', ')} in ${tag.raw.replace(/\s+/g, ' ').slice(0, 120)}`,
  ).toBe(true);
}

const P0_P1_BUTTON_FILES = [
  'components/container/FormFooter.vue',
  'components/panels/SearchPanel.vue',
  'components/chat/ChatTimeline.vue',
  'components/panels/MediaPanel.vue',
  'components/chat/TurnMessage.vue',
  'components/container/WindowDockButton.vue',
  'views/PopoutView.vue',
  'components/chat/NewChatDialog.vue',
  'components/guided/GuidedDialog.vue',
  'components/guided/GuidedRequestCard.vue',
  'components/guided/GuidedDiagnostics.vue',
  'components/panels/ActivityPanel.vue',
  'components/context/ExtensionViewer.vue',
  'components/context/MetaList.vue',
  'components/context/BlocksList.vue',
  'components/settings/SettingsNewChatsTab.vue',
  'components/settings/SettingsPromptsTab.vue',
  'components/chat/SlashMenu.vue',
  'views/ChatsView.vue',
  'components/panels/EntryEditor.vue',
  'components/settings/SettingsAccountTab.vue',
] as const;

const STRICT_BUTTON_FILES: ReadonlyArray<{
  file: string;
  tokens: readonly TargetToken[];
  min: number;
}> = [
  { file: 'components/guided/GuidedDialog.vue', tokens: ['touch-target'], min: 10 },
  { file: 'components/guided/GuidedRequestCard.vue', tokens: ['touch-target'], min: 7 },
  { file: 'components/guided/GuidedDiagnostics.vue', tokens: ['touch-target'], min: 2 },
  { file: 'components/panels/ActivityPanel.vue', tokens: ['touch-target'], min: 4 },
  {
    file: 'components/context/ExtensionViewer.vue',
    tokens: ['touch-target', 'hit-target'],
    min: 4,
  },
  { file: 'components/context/BlocksList.vue', tokens: ['touch-target'], min: 1 },
  { file: 'components/settings/SettingsNewChatsTab.vue', tokens: ['touch-target'], min: 2 },
  { file: 'components/settings/SettingsPromptsTab.vue', tokens: ['touch-target'], min: 1 },
  { file: 'components/chat/SlashMenu.vue', tokens: ['touch-target'], min: 1 },
  { file: 'components/chat/NewChatDialog.vue', tokens: ['touch-target'], min: 6 },
];

const RECIPE_HOOKS: ReadonlyArray<{
  file: string;
  match: string;
  tokens: readonly TargetToken[];
  min: number;
}> = [
  { file: 'components/container/FormFooter.vue', match: 'data-footer-reload', tokens: ['touch-target'], min: 1 },
  { file: 'components/container/FormFooter.vue', match: 'data-footer-overwrite', tokens: ['touch-target'], min: 1 },
  { file: 'components/panels/SearchPanel.vue', match: 'data-search-input', tokens: ['touch-target'], min: 1 },
  {
    file: 'components/panels/SearchPanel.vue',
    match: 'data-search-copy-request-id',
    tokens: ['hit-target', 'touch-square'],
    min: 1,
  },
  { file: 'components/panels/SearchPanel.vue', match: 'data-search-retry', tokens: ['touch-target'], min: 1 },
  { file: 'components/chat/ChatTimeline.vue', match: '@click="loadOlder"', tokens: ['touch-target'], min: 2 },
  { file: 'components/panels/MediaPanel.vue', match: '@click="loadOlder"', tokens: ['touch-target'], min: 1 },
  { file: 'views/PopoutView.vue', match: 'Back to app', tokens: ['touch-target'], min: 1 },
  {
    file: 'components/context/MetaList.vue',
    match: 'data-meta-copy',
    tokens: ['hit-target', 'touch-square'],
    min: 1,
  },
  { file: 'views/ChatsView.vue', match: 'aria-label="Search chats"', tokens: ['touch-target'], min: 1 },
];

const DUAL_DIMENSION_BUTTON_FILES = [
  'components/chat/TurnMessage.vue',
  'components/settings/SettingsAccountTab.vue',
] as const;

describe('P0/P1 touch target coverage', () => {
  it.each(P0_P1_BUTTON_FILES)(
    '%s buttons carry a touch-target recipe or size utility class',
    (file) => {
      const tags = buttonTags(file);
      expect(tags.length, `${file} should contain button controls`).toBeGreaterThan(0);
      for (const tag of tags) expectTagTarget(file, tag, TARGET_TOKENS);
    },
  );

  it.each(STRICT_BUTTON_FILES.map((entry) => [entry.file, entry] as const))(
    '%s touched buttons carry the expected recipe token',
    (file, entry) => {
      const tags = buttonTags(file);
      expect(tags.length, `${file} button coverage`).toBeGreaterThanOrEqual(entry.min);
      for (const tag of tags) expectTagTarget(file, tag, entry.tokens);
    },
  );

  it.each(RECIPE_HOOKS.map((entry) => [entry.file, entry] as const))(
    '%s hook %s carries the touch recipe',
    (file, entry) => {
      const tags = tagsMatching(file, entry.match).filter(
        (tag) => /^<(?:UButton|button|UInput|USelect|USelectMenu)\b/.test(tag.raw),
      );
      expect(tags.length, `${file} ${entry.match}`).toBeGreaterThanOrEqual(entry.min);
      for (const tag of tags) expectTagTarget(file, tag, entry.tokens);
    },
  );

  it.each(DUAL_DIMENSION_BUTTON_FILES)(
    '%s compact square/icon buttons cover both touch dimensions',
    (file) => {
      const tags = buttonTags(file);
      expect(tags.length).toBeGreaterThan(0);
      for (const tag of tags) {
        // A button with a written label is wide enough by itself.
        if (/\slabel="/.test(tag.raw)) continue;
        const both = (height: TargetToken, width: TargetToken) =>
          tokenPresent(tag.raw, height) && tokenPresent(tag.raw, width);
        expect(
          tokenPresent(tag.raw, 'hit-target') ||
            both('touch-target', 'touch-square') ||
            both('min-h-11', 'min-w-11'),
          `${file}:${tag.line}`,
        ).toBe(true);
      }
    },
  );

  it('shares WindowDockButton across chrome, popouts, lightbox, and inspector without duplicate dock markup', () => {
    for (const file of [
      'components/container/WindowChromeFrame.vue',
      'views/PopoutView.vue',
    ]) {
      const text = source(file);
      expect(text, `${file} WindowDockButton reuse`).toContain('WindowDockButton');
      expect(text, `${file} duplicate dock markup`).not.toContain('data-window-dock');
    }
    expect(source('components/media/MediaSurfaceFrame.vue')).toContain('WindowChromeFrame');
    for (const file of ['components/media/MediaLightbox.vue', 'components/media/MediaInspector.vue']) {
      expect(source(file), `${file} shared media frame`).toContain('MediaSurfaceFrame');
      expect(source(file), `${file} duplicate dock markup`).not.toContain('data-window-dock');
    }
    const dock = tagsMatching('components/container/WindowDockButton.vue', 'data-window-dock');
    expect(dock).toHaveLength(1);
    expect(tokenPresent(dock[0]!.raw, 'touch-target')).toBe(true);
  });

});
