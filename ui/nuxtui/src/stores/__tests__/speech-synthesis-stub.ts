import { vi } from 'vitest';

class FakeUtterance {
  voice: { voiceURI: string } | null = null;
  lang = '';
  onstart?: () => void;
  onend?: () => void;
  onerror?: (event: { error: string }) => void;
  constructor(readonly text: string) {}
}

/** Stands in for the browser's voices: the test says when one starts and ends. */
export class FakeSynthesis extends EventTarget {
  /** Text and voice of everything said. */
  readonly said: Array<[string, string | undefined]> = [];
  private last?: FakeUtterance;
  cancel = vi.fn(() => {
    // As browsers do, the events of what was cancelled still arrive.
    this.last?.onerror?.({ error: 'interrupted' });
  });

  constructor(public names: string[]) {
    super();
  }

  getVoices = () =>
    this.names.map((name, i) => ({ name, voiceURI: name, lang: 'en-US', default: i === 0, localService: true }));

  speak = (utterance: FakeUtterance): void => {
    this.last = utterance;
    this.said.push([utterance.text, utterance.voice?.voiceURI]);
  };

  start = (): void => this.last?.onstart?.();
  end = (): void => this.last?.onend?.();
  fail = (error: string): void => this.last?.onerror?.({ error });
}

export function stubSynthesis(names: string[]): FakeSynthesis {
  const synth = new FakeSynthesis(names);
  vi.stubGlobal('speechSynthesis', synth);
  vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
  return synth;
}
