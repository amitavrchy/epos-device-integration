export type WeightUnit = 'kg' | 'g' | 'lb' | 'oz';

export interface WeightReading {
  weight: number | null;
  unit: WeightUnit | string;
  stable: boolean;
  zero?: boolean;
  net?: boolean;
  overCapacity?: boolean;
  underCapacity?: boolean;
  status?: string;
  raw: string;
  error?: string;
}

export interface ScaleProtocol {
  readonly name: string;
  /** Bytes to request a weight, or null for continuous-output scales. */
  requestWeight(): Buffer | null;
  zero?(): Buffer | null;
  tare?(): Buffer | null;
  /** Feed received bytes; returns complete readings parsed so far. */
  feed(chunk: Buffer): WeightReading[];
  reset(): void;
}

const CR = '\r';

/** Split a stream on CR (optionally followed by LF) keeping partial tail. */
export class FrameBuffer {
  private buf = '';
  push(chunk: Buffer): string[] {
    this.buf += chunk.toString('latin1');
    const frames: string[] = [];
    let idx: number;
    while ((idx = this.buf.search(/[\r\n\x03]/)) !== -1) {
      const frame = this.buf.slice(0, idx);
      this.buf = this.buf.slice(idx + 1);
      if (frame.length) frames.push(frame);
    }
    if (this.buf.length > 256) this.buf = this.buf.slice(-64);
    return frames;
  }
  reset(): void { this.buf = ''; }
}

/**
 * Avery Weigh-Tronix / NCI Standard serial protocol SCP-01 (document 8408-14788-01 Rev E).
 * Command: 'W' CR requests weight.
 * Response: LF xxxx.xxuu CR LF hh... CR ETX
 * Status byte 1: bit0 = in motion (0 = stable), bit1 = at zero. Status byte 2: bit0 under capacity, bit1 over capacity.
 * Over/under capacity display is sent as carets/underscores.
 *
 * The Brecknell 67XXU series (incl. 6710U) lists SCP01 = "Emulates NCI protocol" as an output option in its
 * service manual, so this parser applies when the 6710U is configured for SCP01. Other output modes
 * (SCP02 ECR, SCP03 Toledo 8213, etc.) need the configurable parser.
 */
export class NciScp01Protocol implements ScaleProtocol {
  readonly name = 'nci-scp01';
  private frames = new FrameBuffer();
  private pendingWeight: { weight: number | null; unit: string; error?: string; raw: string } | null = null;

  requestWeight(): Buffer { return Buffer.from('W' + CR, 'latin1'); }
  zero(): Buffer { return Buffer.from('Z' + CR, 'latin1'); }
  tare(): Buffer { return Buffer.from('T' + CR, 'latin1'); }
  reset(): void { this.frames.reset(); this.pendingWeight = null; }

  feed(chunk: Buffer): WeightReading[] {
    const out: WeightReading[] = [];
    // Keep ETX as frame delimiter handling: FrameBuffer splits on CR/LF/ETX, so status arrives as its own frame.
    const text = chunk.toString('latin1');
    const parts = this.frames.push(chunk);
    void text;
    for (const part of parts) {
      const f = part.replace(/^\n+/, '');
      if (!f) continue;
      const weightMatch = /^\s*(-?\d+(?:\.\d+)?)\s*([a-zA-Z]+)\s*$/.exec(f);
      const special = /^\s*([\^_-]{3,})\s*([a-zA-Z]*)\s*$/.exec(f);
      if (this.pendingWeight && /^[\x20-\x7f]{2,3}$/.test(f) && !weightMatch && !/[a-zA-Z]{2}/.test(f)) {
        out.push(this.withStatus(this.pendingWeight, f));
        this.pendingWeight = null;
        continue;
      }
      if (weightMatch) {
        this.pendingWeight = { weight: Number(weightMatch[1]), unit: normalizeUnit(weightMatch[2]!), raw: f };
      } else if (special) {
        const ch = special[1]![0];
        this.pendingWeight = { weight: null, unit: normalizeUnit(special[2] || ''), error: ch === '^' ? 'over capacity' : ch === '_' ? 'under capacity' : 'zero error', raw: f };
      } else if (f.trim() === '?') {
        out.push({ weight: null, unit: '', stable: false, raw: f, error: 'unrecognised command' });
      }
    }
    return out;
  }

  private withStatus(w: { weight: number | null; unit: string; error?: string; raw: string }, status: string): WeightReading {
    const s1 = status.charCodeAt(0);
    const s2 = status.length > 1 ? status.charCodeAt(1) : 0x30;
    const inMotion = (s1 & 0x01) === 1;
    return {
      weight: w.weight,
      unit: w.unit,
      stable: !inMotion && !w.error,
      zero: (s1 & 0x02) === 2,
      underCapacity: (s2 & 0x01) === 1,
      overCapacity: (s2 & 0x02) === 2 || w.error === 'over capacity',
      status,
      raw: w.raw,
      error: w.error,
    };
  }
}

export function normalizeUnit(u: string): string {
  const x = u.trim().toLowerCase();
  if (x === 'kg' || x === 'kgs') return 'kg';
  if (x === 'g' || x === 'gr') return 'g';
  if (x === 'lb' || x === 'lbs') return 'lb';
  if (x === 'oz') return 'oz';
  return x;
}

export interface RegexProtocolConfig {
  name?: string;
  /** Command to request weight, e.g. "W\r" or "\x05". Empty = continuous output. */
  requestCommand?: string;
  /**
   * Regular expression (string) with named groups: weight (required), unit, stable, status.
   * Applied to each CR/LF-delimited frame.
   */
  pattern: string;
  /** Value of the 'stable' group that means stable (default 'S' or absent group => stable if no 'M'/'US'). */
  stableValue?: string;
  /** Multiplier applied to the parsed weight (e.g. 0.001 when the scale sends grams as integer). */
  multiplier?: number;
  defaultUnit?: string;
}

/**
 * Configurable parser for scales whose protocol is not publicly documented or not verified
 * (for example the Avery Berkel FX120, whose ECR protocol document was not available).
 * NEEDS VERIFICATION WITH THE DEVICE: capture raw bytes from the scale and adjust pattern/requestCommand.
 */
export class RegexScaleProtocol implements ScaleProtocol {
  readonly name: string;
  private frames = new FrameBuffer();
  private readonly re: RegExp;

  constructor(private readonly cfg: RegexProtocolConfig) {
    this.name = cfg.name ?? 'regex';
    this.re = new RegExp(cfg.pattern);
  }

  requestWeight(): Buffer | null {
    if (!this.cfg.requestCommand) return null;
    return Buffer.from(unescape(this.cfg.requestCommand), 'latin1');
  }

  reset(): void { this.frames.reset(); }

  feed(chunk: Buffer): WeightReading[] {
    const out: WeightReading[] = [];
    for (const f of this.frames.push(chunk)) {
      const m = this.re.exec(f.replace(/^\n+/, ''));
      if (!m) continue;
      const g = m.groups ?? {};
      const weight = g.weight !== undefined ? Number(g.weight.replace(/\s/g, '')) * (this.cfg.multiplier ?? 1) : null;
      let stable = true;
      if (g.stable !== undefined) stable = this.cfg.stableValue !== undefined ? g.stable === this.cfg.stableValue : !/^(M|US|U|\?)$/i.test(g.stable.trim());
      if (g.status !== undefined && /U/i.test(g.status)) stable = false;
      out.push({ weight: weight !== null && Number.isFinite(weight) ? weight : null, unit: normalizeUnit(g.unit ?? this.cfg.defaultUnit ?? ''), stable, status: g.status, raw: f });
    }
    return out;
  }
}

function unescape(s: string): string {
  return s.replace(/\\r/g, '\r').replace(/\\n/g, '\n').replace(/\\x([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

/**
 * Continuous ASCII output parser: many retail scales stream frames like "ST,GS,+001.234kg".
 * Provided as a generic default for continuous-mode scales. NEEDS VERIFICATION per model.
 */
export const continuousAsciiDefaults: RegexProtocolConfig = {
  name: 'continuous-ascii',
  pattern: '(?<stable>ST|US)?[,\\s]*(?:GS|NT)?[,\\s]*(?<weight>[-+ ]?\\d+[.,]?\\d*)\\s*(?<unit>kg|g|lb|oz)?',
  stableValue: 'ST',
};

export function createScaleProtocol(protocol: string, settings: Record<string, unknown> = {}): ScaleProtocol {
  switch (protocol) {
    case 'nci-scp01':
    case 'brecknell-6710u':
      return new NciScp01Protocol();
    case 'continuous-ascii':
      return new RegexScaleProtocol({ ...continuousAsciiDefaults, ...(settings.parser as object ?? {}) });
    case 'regex':
    case 'avery-berkel-fx120':
    default: {
      const parser = (settings.parser as RegexProtocolConfig | undefined) ?? {
        name: protocol,
        requestCommand: 'W\\r',
        pattern: '(?<weight>[-+ ]?\\d+\\.\\d+)\\s*(?<unit>kg|g|lb|oz)?',
      };
      return new RegexScaleProtocol({ ...parser, name: parser.name ?? protocol });
    }
  }
}
