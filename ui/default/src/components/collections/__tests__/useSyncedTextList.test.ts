import { describe, expect, it } from 'vitest';
import { nextTick, ref } from 'vue';
import { formatTagList, parseTagList } from '../collection-helpers';
import { useSyncedTextList } from '../useSyncedTextList';

function normalizeTags(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((entry): entry is string => typeof entry === 'string') : [];
}

function setup(initial: string[]) {
  const model = ref<string[]>(initial);
  const field = useSyncedTextList({
    initial: model.value,
    read: () => model.value,
    format: formatTagList,
    parse: (text) => parseTagList(text),
    normalize: normalizeTags,
    write: (next) => {
      model.value = next;
    },
  });
  return { model, field };
}

describe('useSyncedTextList', () => {
  it('keeps raw typing text while echoing its own write', async () => {
    const { model, field } = setup(['a', 'b']);
    field.onInput('a, b, ');
    await nextTick();
    expect(model.value).toEqual(['a', 'b']);
    expect(field.text.value).toBe('a, b, ');
  });

  it('resyncs external updates even when content equals the last local list', async () => {
    const { model, field } = setup(['a', 'b']);
    field.onInput('a, b, ');
    await nextTick();
    expect(field.text.value).toBe('a, b, ');

    model.value = ['a', 'b'];
    await nextTick();
    expect(field.text.value).toBe('a, b');
  });

  it('applies external content changes to the text field', async () => {
    const { model, field } = setup(['a']);
    model.value = ['x', 'y'];
    await nextTick();
    expect(field.text.value).toBe('x, y');
  });
});
