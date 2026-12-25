// Drive a TagListInput from a surface test: replaces its whole list. Typing,
// Enter and paste are covered by TagListInput's own test.
import type { ComponentInternalInstance } from 'vue';
import TagListInput from '@/components/library/editors/TagListInput.vue';

function tagField(selector: string): ComponentInternalInstance | null {
  const element = document.body.querySelector(selector) as
    | (Element & { __vueParentComponent?: ComponentInternalInstance })
    | null;
  let instance = element?.__vueParentComponent ?? null;
  while (instance && instance.type !== (TagListInput as unknown)) instance = instance.parent;
  return instance;
}

/** False when `selector` is not a tag field. */
export function setTags(selector: string, text: string): boolean {
  const field = tagField(selector);
  if (!field) return false;
  field.emit(
    'update:modelValue',
    [...new Set(text.split(/[,\n]/).map((tag) => tag.trim()).filter(Boolean))],
  );
  return true;
}

export function tagsOf(selector: string): string[] {
  return [...((tagField(selector)?.props.modelValue as string[] | undefined) ?? [])];
}
