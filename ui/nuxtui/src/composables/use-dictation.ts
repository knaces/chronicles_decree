// Dictation by the browser's own speech recognition. It hands over finished
// phrases; what happens to them is the caller's business. The microphone exists
// for secure pages only (HTTPS or localhost), so elsewhere `supported` is false.
import { onScopeDispose, ref } from 'vue';

interface RecognitionResult {
  readonly isFinal: boolean;
  readonly 0?: { readonly transcript: string };
}

interface Recognition {
  lang: string;
  continuous: boolean;
  onresult: ((event: { resultIndex: number; results: ArrayLike<RecognitionResult> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type RecognitionConstructor = new () => Recognition;

const SERVICE_FAILED = "The browser's speech recognition is not available right now.";
const ERRORS: Record<string, string> = {
  'not-allowed': 'The browser does not let this page use the microphone. Allow it in the site settings.',
  'audio-capture': 'No microphone was found.',
  'language-not-supported': 'The browser does not recognize speech in its own language.',
};
/** Silence and stopping are no failures. */
const QUIET_ERRORS = new Set(['no-speech', 'aborted']);

function recognitionConstructor(): RecognitionConstructor | undefined {
  const scope = globalThis as {
    isSecureContext?: boolean;
    SpeechRecognition?: RecognitionConstructor;
    webkitSpeechRecognition?: RecognitionConstructor;
  };
  // Some browsers keep the constructor on plain HTTP, where it can only fail.
  return scope.isSecureContext ? (scope.SpeechRecognition ?? scope.webkitSpeechRecognition) : undefined;
}

export function useDictation(onPhrase: (text: string) => void) {
  const Constructor = recognitionConstructor();
  const listening = ref(false);
  const error = ref('');
  let running: Recognition | null = null;

  function start(): void {
    if (!Constructor || running) return;
    const recognition = new Constructor();
    recognition.lang = navigator.language;
    // Chrome on Android repeats earlier phrases while it goes on listening.
    recognition.continuous = !/Android/i.test(navigator.userAgent);
    recognition.onresult = ({ resultIndex, results }) => {
      if (running !== recognition) return;
      for (let i = resultIndex; i < results.length; i += 1) {
        const text = results[i]?.isFinal ? results[i]?.[0]?.transcript.trim() : '';
        if (text) onPhrase(text);
      }
    };
    recognition.onerror = ({ error: code }) => {
      if (running === recognition && !QUIET_ERRORS.has(code)) error.value = ERRORS[code] ?? SERVICE_FAILED;
    };
    recognition.onend = () => {
      if (running === recognition) release();
    };
    error.value = '';
    running = recognition;
    listening.value = true;
    try {
      recognition.start();
    } catch {
      error.value = SERVICE_FAILED;
      release();
    }
  }

  function release(): void {
    running = null;
    listening.value = false;
  }

  /** Stop listening; a phrase just spoken still arrives. */
  function finish(): void {
    running?.stop();
  }

  /** Stop at once and drop what is not recognized yet. */
  function cancel(): void {
    const recognition = running;
    release();
    recognition?.abort();
  }

  onScopeDispose(cancel);

  return { supported: Constructor !== undefined, listening, error, start, finish, cancel };
}
