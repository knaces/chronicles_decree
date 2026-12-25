// What the place an editor sits in offers it, shown in the editor's own bar:
// a pop-out into a browser window, and Close when the editor covers what it was
// opened from. The host provides them; EditorBar draws only what it gets.
import type { InjectionKey, Ref } from 'vue';

export type EditorHostAction = Readonly<Ref<(() => void) | null>>;

export const EDITOR_POPOUT_KEY: InjectionKey<EditorHostAction> = Symbol('editor-popout');
export const EDITOR_CLOSE_KEY: InjectionKey<EditorHostAction> = Symbol('editor-close');
