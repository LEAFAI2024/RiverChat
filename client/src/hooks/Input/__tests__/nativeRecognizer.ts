/** Controllable Web Speech boundary; the recognition manager and React hook stay real. */
export default class NativeRecognizer extends EventTarget {
  static current: NativeRecognizer;
  continuous = false;
  interimResults = false;
  lang = '';
  starts = 0;
  stops = 0;
  aborts = 0;
  private results: RecognitionResult[] = [];
  onresult: ((event: { resultIndex: number; results: RecognitionResult[] }) => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;

  constructor() {
    super();
    NativeRecognizer.current = this;
  }

  start() {
    this.starts += 1;
    this.results = [];
  }

  stop() {
    this.stops += 1;
  }

  abort() {
    this.aborts += 1;
    queueMicrotask(() => this.end());
  }

  result(text: string, isFinal: boolean) {
    const lastIndex = this.results.length - 1;
    const resultIndex =
      lastIndex >= 0 && !this.results[lastIndex].isFinal ? lastIndex : this.results.length;
    this.results[resultIndex] = { 0: { transcript: text, confidence: 1 }, isFinal };
    const payload = { resultIndex, results: [...this.results] };
    this.onresult?.(payload);
    this.dispatchEvent(Object.assign(new Event('result'), payload));
  }

  end() {
    this.dispatchEvent(new Event('audioend'));
    this.onend?.();
    this.dispatchEvent(new Event('end'));
  }
}

type RecognitionResult = { 0: { transcript: string; confidence: number }; isFinal: boolean };
