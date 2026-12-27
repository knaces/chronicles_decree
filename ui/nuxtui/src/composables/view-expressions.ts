// The pictures that go with replies in the open chat. The workspace provides
// them once; message rows inject them.
import { computed, inject, provide, watch, type ComputedRef, type InjectionKey } from 'vue';
import { feelingsOf, type ExpressionSpeaker } from '@/shared/expressions';
import { useChatStore } from '@/stores';

export interface FeelingChoice {
  name: string;
  src: string;
}

export interface FeelingView {
  /** Picture of the feeling shown now; empty before the speaker has one. */
  src: string;
  name: string;
  choices: FeelingChoice[];
}

interface ViewExpressions {
  row(rowId: string): FeelingView | null;
  /** The speaker's latest picture, for a reply that is still being written. */
  speaker(memberId: string): FeelingView | null;
}

const VIEW_EXPRESSIONS: InjectionKey<ComputedRef<ViewExpressions>> = Symbol('view-expressions');

/** Outside a chat workspace nothing has a picture. */
export function injectViewExpressions(): ComputedRef<ViewExpressions | undefined> {
  const provided = inject(VIEW_EXPRESSIONS, undefined);
  return computed(() => provided?.value);
}

export function provideViewExpressions(): void {
  const chat = useChatStore();
  const speakers = computed<readonly ExpressionSpeaker[]>(() => chat.expressionSpeakers ?? []);
  const feelings = computed(() => feelingsOf(chat.rows ?? [], speakers.value, chat.chosenPictures ?? []));

  // Speakers change with the chat, its roster and its universe; pictures can
  // change at any time, which shows up as a reply naming one not listed.
  watch(
    () =>
      JSON.stringify([
        chat.activeChatId,
        chat.party?.revision,
        chat.settings?.values?.['universe_id'],
        feelings.value.unknown,
      ]),
    () => void chat.loadExpressions?.(),
    { immediate: true },
  );

  function view(speaker: ExpressionSpeaker, name: string): FeelingView {
    const choices: FeelingChoice[] = [];
    for (const picture of speaker.pictures) {
      if (choices.some((choice) => choice.name === picture.name)) continue;
      choices.push({
        name: picture.name,
        src: chat.expressionUrl(speaker.entity_kind, speaker.entity_id, picture.media_id),
      });
    }
    const chosen = (chat.chosenPictures ?? []).find((picture) => picture.name === name);
    const src =
      choices.find((choice) => choice.name === name)?.src ??
      (chosen ? chat.expressionUrl(chosen.entity_kind, chosen.entity_id, chosen.media_id) : '');
    return { name, src, choices };
  }

  provide(
    VIEW_EXPRESSIONS,
    computed<ViewExpressions>(() => ({
      row(rowId) {
        const feeling = feelings.value.byRow.get(rowId);
        return feeling ? view(feeling.speaker, feeling.name) : null;
      },
      speaker(memberId) {
        const speaker = speakers.value.find((entry) => entry.member_id === memberId);
        const name = feelings.value.latest.get(memberId);
        return speaker && name ? view(speaker, name) : null;
      },
    })),
  );
}
