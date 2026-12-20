export interface KeyStroke {
  key: string;
  /** Timestamp in ms (performance.now() or Date.now()). */
  t: number;
}

export interface WedgeOptions {
  /** Maximum average interval between keys (ms) for the input to count as a scan. */
  maxInterKeyMs?: number;
  /** Minimum barcode length. */
  minLength?: number;
  /** Terminator keys sent by the scanner. */
  terminators?: string[];
  /** Maximum gap (ms) after which the buffer is reset. */
  resetGapMs?: number;
}

export interface WedgeResult {
  value: string;
  source: 'scanner' | 'keyboard';
  length: number;
  durationMs: number;
  avgIntervalMs: number;
  maxIntervalMs: number;
  terminator: string;
}

/**
 * Distinguishes USB/wireless HID keyboard-wedge scanner input from manual typing.
 * Scanners emit characters in a rapid burst (typically < 20 ms apart) and end with Enter/Tab;
 * humans type far slower. Feed keystrokes one by one; a result is returned when a terminator arrives.
 *
 * The same algorithm runs in the till frontend (browser keydown events); this server-side copy
 * lets the bridge classify keystroke traces sent by clients and supports testing.
 */
export class WedgeDetector {
  private buffer: KeyStroke[] = [];
  private readonly maxInterKeyMs: number;
  private readonly minLength: number;
  private readonly terminators: string[];
  private readonly resetGapMs: number;

  constructor(opts: WedgeOptions = {}) {
    this.maxInterKeyMs = opts.maxInterKeyMs ?? 35;
    this.minLength = opts.minLength ?? 3;
    this.terminators = opts.terminators ?? ['Enter', 'Tab'];
    this.resetGapMs = opts.resetGapMs ?? 500;
  }

  reset(): void { this.buffer = []; }

  push(k: KeyStroke): WedgeResult | null {
    const last = this.buffer[this.buffer.length - 1];
    if (last && k.t - last.t > this.resetGapMs) this.buffer = [];

    if (this.terminators.includes(k.key)) {
      const strokes = this.buffer;
      this.buffer = [];
      if (strokes.length === 0) return null;
      return this.classify(strokes, k);
    }
    if (k.key.length === 1) this.buffer.push(k);
    return null;
  }

  private classify(strokes: KeyStroke[], terminator: KeyStroke): WedgeResult {
    const intervals: number[] = [];
    for (let i = 1; i < strokes.length; i++) intervals.push(strokes[i]!.t - strokes[i - 1]!.t);
    intervals.push(terminator.t - strokes[strokes.length - 1]!.t);
    const avg = intervals.reduce((a, b) => a + b, 0) / intervals.length;
    const max = Math.max(...intervals);
    const value = strokes.map((s) => s.key).join('');
    const fast = strokes.length >= this.minLength && avg <= this.maxInterKeyMs && max <= this.maxInterKeyMs * 3;
    return {
      value,
      source: fast ? 'scanner' : 'keyboard',
      length: value.length,
      durationMs: terminator.t - strokes[0]!.t,
      avgIntervalMs: Math.round(avg * 100) / 100,
      maxIntervalMs: max,
      terminator: terminator.key,
    };
  }

  /** Classify a whole trace at once. */
  static classifyTrace(trace: KeyStroke[], opts?: WedgeOptions): WedgeResult | null {
    const d = new WedgeDetector(opts);
    let res: WedgeResult | null = null;
    for (const k of trace) res = d.push(k) ?? res;
    return res;
  }
}
