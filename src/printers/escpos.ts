export const ESC = 0x1b;
export const GS = 0x1d;
export const FS = 0x1c;
export const DLE = 0x10;
export const EOT = 0x04;
export const LF = 0x0a;

export type Align = 'left' | 'center' | 'right';
export type PrinterDialect = 'escpos-epson' | 'escpos-pos80' | 'star-escpos' | 'bixolon-srp275';

export interface DialectProfile {
  dialect: PrinterDialect;
  /** Default characters per line in Font A. */
  charsPerLine: number;
  /** Impact (dot-matrix) printers have no auto-cutter and print slower. */
  impact: boolean;
  supportsCut: boolean;
  supportsQr: boolean;
  description: string;
}

export const DIALECTS: Record<PrinterDialect, DialectProfile> = {
  'escpos-epson': { dialect: 'escpos-epson', charsPerLine: 42, impact: false, supportsCut: true, supportsQr: true, description: 'Epson TM series and Epson-compatible ESC/POS thermal printers' },
  'escpos-pos80': { dialect: 'escpos-pos80', charsPerLine: 48, impact: false, supportsCut: true, supportsQr: true, description: 'Generic POS80 / POS80Gx-style 80mm thermal printers (ESC/POS compatible)' },
  'star-escpos': { dialect: 'star-escpos', charsPerLine: 48, impact: false, supportsCut: true, supportsQr: true, description: 'Star TSP series in ESC/POS emulation mode (NOT Star Line mode)' },
  'bixolon-srp275': { dialect: 'bixolon-srp275', charsPerLine: 40, impact: true, supportsCut: false, supportsQr: false, description: 'Bixolon SRP-275 dot-matrix impact kitchen printer (ESC/POS commands)' },
};

/**
 * Incremental ESC/POS byte builder. Commands follow the public Epson ESC/POS command reference.
 */
export class EscPosBuilder {
  private chunks: Buffer[] = [];

  constructor(readonly profile: DialectProfile = DIALECTS['escpos-epson']) {}

  raw(bytes: number[] | Buffer): this {
    this.chunks.push(Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes));
    return this;
  }

  /** ESC @ - initialise printer. */
  init(): this { return this.raw([ESC, 0x40]); }

  /** Text in latin1; unsupported characters are replaced with '?'. */
  text(value: string): this {
    const safe = value.replace(/[^\x00-\xff]/g, (ch) => transliterate(ch));
    this.chunks.push(Buffer.from(safe, 'latin1'));
    return this;
  }

  line(value = ''): this { return this.text(value).raw([LF]); }

  feed(lines = 1): this { return this.raw([ESC, 0x64, Math.max(0, Math.min(255, lines))]); }

  align(a: Align): this { return this.raw([ESC, 0x61, a === 'center' ? 1 : a === 'right' ? 2 : 0]); }

  bold(on: boolean): this { return this.raw([ESC, 0x45, on ? 1 : 0]); }

  underline(on: boolean): this { return this.raw([ESC, 0x2d, on ? 1 : 0]); }

  /** GS ! n - character size, width/height multipliers 1..8. */
  size(width = 1, height = 1): this {
    const w = Math.max(1, Math.min(8, width)) - 1;
    const h = Math.max(1, Math.min(8, height)) - 1;
    return this.raw([GS, 0x21, (w << 4) | h]);
  }

  /** ESC M n - font A (0) or B (1). */
  font(b: boolean): this { return this.raw([ESC, 0x4d, b ? 1 : 0]); }

  /** ESC t n - select character code table. */
  codePage(n: number): this { return this.raw([ESC, 0x74, n]); }

  /** Reverse (white on black) GS B n. */
  invert(on: boolean): this { return this.raw([GS, 0x42, on ? 1 : 0]); }

  /**
   * Cut paper. GS V 66 n feeds and partial-cuts on Epson-compatible printers.
   * Impact printers such as the SRP-275 have no cutter; feed instead so the ticket can be torn.
   */
  cut(partial = true): this {
    if (!this.profile.supportsCut) return this.feed(6);
    return this.raw([GS, 0x56, partial ? 66 : 65, 3]);
  }

  /**
   * ESC p m t1 t2 - generate pulse on drawer kick-out connector.
   * m = 0 pin 2, m = 1 pin 5. On time = t1 x 2 ms, off time = t2 x 2 ms.
   */
  drawerKick(pin: 2 | 5 = 2, onTimeMs = 50, offTimeMs = 500): this {
    const t1 = Math.max(1, Math.min(255, Math.round(onTimeMs / 2)));
    const t2 = Math.max(1, Math.min(255, Math.round(offTimeMs / 2)));
    return this.raw([ESC, 0x70, pin === 5 ? 1 : 0, t1, t2]);
  }

  /** ESC B n t - buzzer (supported by many kitchen printers incl. Bixolon SRP-275). */
  beep(times = 2, duration = 3): this { return this.raw([ESC, 0x42, times, duration]); }

  /** 1D barcode using GS k m n d... (function B). */
  barcode(data: string, type: 'UPC-A' | 'EAN-13' | 'EAN-8' | 'CODE39' | 'CODE128' = 'CODE128', height = 60, width = 2, hri: 'none' | 'above' | 'below' = 'below'): this {
    const codes = { 'UPC-A': 65, 'EAN-13': 67, 'EAN-8': 68, CODE39: 69, CODE128: 73 } as const;
    this.raw([GS, 0x68, height]);
    this.raw([GS, 0x77, Math.max(2, Math.min(6, width))]);
    this.raw([GS, 0x48, hri === 'none' ? 0 : hri === 'above' ? 1 : 2]);
    let payload = Buffer.from(data, 'latin1');
    if (type === 'CODE128' && payload[0] !== 0x7b) payload = Buffer.concat([Buffer.from('{B', 'latin1'), payload]);
    this.raw([GS, 0x6b, codes[type], payload.length]);
    this.chunks.push(payload);
    return this;
  }

  /**
   * QR code using GS ( k (model 2). Not available on most impact printers; falls back to printing the data as text.
   */
  qr(data: string, moduleSize = 6, ec: 'L' | 'M' | 'Q' | 'H' = 'M'): this {
    if (!this.profile.supportsQr) return this.align('center').line(data).align('left');
    const payload = Buffer.from(data, 'latin1');
    this.raw([GS, 0x28, 0x6b, 4, 0, 49, 65, 50, 0]); // model 2
    this.raw([GS, 0x28, 0x6b, 3, 0, 49, 67, Math.max(1, Math.min(16, moduleSize))]); // module size
    this.raw([GS, 0x28, 0x6b, 3, 0, 49, 69, { L: 48, M: 49, Q: 50, H: 51 }[ec]]); // error correction
    const len = payload.length + 3;
    this.raw([GS, 0x28, 0x6b, len & 0xff, (len >> 8) & 0xff, 49, 80, 48]);
    this.chunks.push(payload);
    this.raw([GS, 0x28, 0x6b, 3, 0, 49, 81, 48]); // print
    return this;
  }

  /** DLE EOT n - real-time status request (n=1 printer, 2 offline cause, 4 paper roll sensor). */
  statusRequest(n: 1 | 2 | 3 | 4 = 1): this { return this.raw([DLE, EOT, n]); }

  build(): Buffer { return Buffer.concat(this.chunks); }
}

function transliterate(ch: string): string {
  const map: Record<string, string> = { '৳': 'BDT ', '€': 'EUR ', '£': 'GBP ', '’': "'", '‘': "'", '“': '"', '”': '"', '–': '-', '—': '-' };
  return map[ch] ?? '?';
}
