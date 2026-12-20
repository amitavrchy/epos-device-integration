/**
 * Bixolon SLCS (Bixolon Label Printer Command Language) builder.
 * Source of command syntax: BIXOLON SLCS Programming Manual (SLP-DX220/DX223/DX420/DX423 series), Rev 1.04.
 *
 * Choice: SLCS is the native language of the SLP-DX220 and is documented by Bixolon for that model, so
 * labels are generated in SLCS. ZPL-compatible emulation exists on some Bixolon models, but ZPL support
 * on the DX220 specifically was not verified, so a ZPL builder is provided only as an optional alternative.
 *
 * Rules from the manual: commands are case-sensitive; each command line ends with CR+LF; the P command
 * must be terminated by CR.
 */
const CRLF = '\r\n';

export interface LabelSize {
  /** Dots per inch; SLP-DX220 is 203 dpi. */
  dpi: number;
  widthMm: number;
  heightMm: number;
  gapMm: number;
}

export const mmToDots = (mm: number, dpi: number) => Math.round((mm / 25.4) * dpi);

export function slcsEscape(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export type SlcsBarcode = 'CODE39' | 'CODE128' | 'EAN13' | 'EAN8' | 'UPCA';
const BARCODE_CODES: Record<SlcsBarcode, number> = { CODE39: 0, CODE128: 1, UPCA: 5, EAN13: 7, EAN8: 8 };

export class SlcsBuilder {
  private lines: string[] = [];

  clearBuffer(): this { this.lines.push('CB'); return this; }
  setWidthDots(dots: number): this { this.lines.push('SW' + Math.round(dots)); return this; }
  /** SL length, gap (, media type, offset). Media type 0 = gap. */
  setLengthDots(lengthDots: number, gapDots: number, mediaType = 0): this {
    this.lines.push('SL' + Math.round(lengthDots) + ',' + Math.round(gapDots) + ',' + mediaType);
    return this;
  }
  speed(n: number): this { this.lines.push('SS' + n); return this; }
  density(n: number): this { this.lines.push('SD' + n); return this; }

  /** T x,y,font,hMul,vMul,spacing,rotation,reverse,bold,'DATA' */
  text(x: number, y: number, data: string, opts: { font?: number | string; hMul?: number; vMul?: number; bold?: boolean; rotation?: 0 | 1 | 2 | 3 } = {}): this {
    this.lines.push(['T' + Math.round(x), Math.round(y), opts.font ?? 3, opts.hMul ?? 1, opts.vMul ?? 1, 0, opts.rotation ?? 0, 'N', opts.bold ? 'B' : 'N'].join(',') + ",'" + slcsEscape(data) + "'");
    return this;
  }

  /** B1 x,y,type,narrow,wide,height,rotation,hri,'DATA' */
  barcode1d(x: number, y: number, data: string, opts: { type?: SlcsBarcode; narrow?: number; wide?: number; height?: number; hri?: number } = {}): this {
    this.lines.push(['B1' + Math.round(x), Math.round(y), BARCODE_CODES[opts.type ?? 'EAN13'], opts.narrow ?? 2, opts.wide ?? 4, opts.height ?? 60, 0, opts.hri ?? 1].join(',') + ",'" + slcsEscape(data) + "'");
    return this;
  }

  /** Print p1 sets, p2 copies. */
  print(sets = 1, copies = 1): this { this.lines.push('P' + sets + ',' + copies); return this; }

  toString(): string { return this.lines.join(CRLF) + '\r'; }

  build(): Buffer { return Buffer.from(this.toString(), 'latin1'); }
}

export interface ProductLabel {
  name: string;
  barcode: string;
  price?: number;
  currencySymbol?: string;
  sku?: string;
  /** Number of labels to print. */
  copies?: number;
  extraLines?: string[];
}

export function buildProductLabelSlcs(label: ProductLabel, size: LabelSize): Buffer {
  const w = mmToDots(size.widthMm, size.dpi);
  const h = mmToDots(size.heightMm, size.dpi);
  const b = new SlcsBuilder();
  b.clearBuffer().setWidthDots(w).setLengthDots(h, mmToDots(size.gapMm, size.dpi));
  b.text(16, 12, label.name.slice(0, 28), { font: 3, bold: true });
  let y = 48;
  if (label.sku) { b.text(16, y, 'SKU: ' + label.sku, { font: 1 }); y += 22; }
  for (const extra of label.extraLines ?? []) { b.text(16, y, extra, { font: 1 }); y += 22; }
  if (label.price !== undefined) b.text(16, y, (label.currencySymbol ?? '') + label.price.toFixed(2), { font: 4, bold: true });
  const barcodeY = Math.max(y + 40, Math.round(h * 0.5));
  const type: SlcsBarcode = /^\d{13}$/.test(label.barcode) ? 'EAN13' : /^\d{12}$/.test(label.barcode) ? 'UPCA' : /^\d{8}$/.test(label.barcode) ? 'EAN8' : 'CODE128';
  const data = type === 'EAN13' ? label.barcode.slice(0, 12) : type === 'UPCA' ? label.barcode.slice(0, 11) : type === 'EAN8' ? label.barcode.slice(0, 7) : label.barcode;
  b.barcode1d(16, barcodeY, data, { type, height: Math.max(30, h - barcodeY - 30) });
  b.print(1, Math.max(1, label.copies ?? 1));
  return b.build();
}

/** Optional ZPL alternative (not verified for the DX220). */
export function buildProductLabelZpl(label: ProductLabel): Buffer {
  const esc = (s: string) => s.replace(/[\^~]/g, ' ');
  const copies = Math.max(1, label.copies ?? 1);
  const lines = [
    '^XA',
    '^FO20,15^A0N,30,30^FD' + esc(label.name) + '^FS',
  ];
  if (label.price !== undefined) lines.push('^FO20,55^A0N,40,40^FD' + esc((label.currencySymbol ?? '') + label.price.toFixed(2)) + '^FS');
  const cmd = /^\d{12,13}$/.test(label.barcode) ? '^BEN,60,Y,N' : '^BCN,60,Y,N,N';
  lines.push('^FO20,110' + cmd + '^FD' + esc(label.barcode.slice(0, /^\d{13}$/.test(label.barcode) ? 12 : 40)) + '^FS');
  lines.push('^PQ' + copies, '^XZ');
  return Buffer.from(lines.join('\n') + '\n', 'latin1');
}
