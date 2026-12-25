import type { Page } from '@playwright/test';

/**
 * Give the page two voices of its own that make no sound: which ones a machine
 * has, if any, differs. As in Chrome the list fills after the page has loaded.
 */
export async function stubBrowserVoices(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const said: Array<[string, string]> = [];
    const voices = ['Ada', 'Ben'].map((name, i) => ({
      name, voiceURI: name, lang: 'en-US', default: i === 0, localService: true,
    }));
    let listed: unknown[] = [];
    let timer = 0;
    class Utterance extends EventTarget {
      voice: { voiceURI: string } | null = null;
      onstart?: () => void;
      onend?: () => void;
      constructor(readonly text: string) {
        super();
      }
    }
    const synth = Object.assign(new EventTarget(), {
      getVoices: () => listed,
      cancel: () => clearTimeout(timer),
      speak: (utterance: Utterance) => {
        said.push([utterance.text, utterance.voice?.voiceURI ?? '']);
        utterance.onstart?.();
        timer = window.setTimeout(() => utterance.onend?.(), 400);
      },
    });
    Object.defineProperty(window, 'speechSynthesis', { value: synth });
    Object.defineProperty(window, 'SpeechSynthesisUtterance', { value: Utterance });
    Object.defineProperty(window, '__said', { value: said });
    window.setTimeout(() => {
      listed = voices;
      synth.dispatchEvent(new Event('voiceschanged'));
    }, 50);
  });
}

/** Text and voice of everything the page let its own voices say. */
export function saidByBrowser(page: Page): Promise<Array<[string, string]>> {
  return page.evaluate(() => (window as unknown as { __said: Array<[string, string]> }).__said);
}

/** Recognition that hears one phrase each time it is started. */
export async function stubRecognition(page: Page, phrase: string): Promise<void> {
  await page.addInitScript((transcript) => {
    class Recognition {
      onresult?: (event: unknown) => void;
      onend?: () => void;
      start(): void {
        const result = { isFinal: true, 0: { transcript } };
        window.setTimeout(() => this.onresult?.({ resultIndex: 0, results: [result] }), 100);
      }
      stop(): void {
        this.onend?.();
      }
      abort(): void {}
    }
    Object.defineProperty(window, 'SpeechRecognition', { value: Recognition });
  }, phrase);
}
