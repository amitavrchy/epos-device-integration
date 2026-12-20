export type PoleProtocol = 'cd5220' | 'escpos' | 'plain';

const ESC = 0x1b;

export interface PoleDisplayOptions {
  protocol?: PoleProtocol;
  columns?: number;
}

/**
 * Pole (VFD/LCD) customer display encoder, 2 lines x 20 columns typical.
 * - cd5220: CLR (0x0C) clears; ESC Q A <data> CR writes upper line; ESC Q B <data> CR writes lower line.
 * - escpos (Epson DM-D compatible): ESC @ init; CLR 0x0C; US $ x y positions cursor; text.
 * - plain: just text lines separated by CR.
 * Protocol selection depends on the display model; verify with the device.
 */
export class PoleDisplayEncoder {
  readonly protocol: PoleProtocol;
  readonly columns: number;

  constructor(opts: PoleDisplayOptions = {}) {
    this.protocol = opts.protocol ?? 'cd5220';
    this.columns = opts.columns ?? 20;
  }

  private fit(text: string): string {
    return text.replace(/[^\x20-\xff]/g, '?').slice(0, this.columns);
  }

  clear(): Buffer {
    if (this.protocol === 'escpos') return Buffer.from([ESC, 0x40, 0x0c]);
    return Buffer.from([0x0c]);
  }

  /** Show two lines. Lines shorter than the width are padded; longer lines are truncated. */
  show(line1: string, line2 = ''): Buffer {
    const l1 = this.fit(line1);
    const l2 = this.fit(line2);
    if (this.protocol === 'cd5220') {
      return Buffer.concat([
        Buffer.from([0x0c]),
        Buffer.from([ESC, 0x51, 0x41]), Buffer.from(l1, 'latin1'), Buffer.from([0x0d]),
        Buffer.from([ESC, 0x51, 0x42]), Buffer.from(l2, 'latin1'), Buffer.from([0x0d]),
      ]);
    }
    if (this.protocol === 'escpos') {
      return Buffer.concat([
        Buffer.from([ESC, 0x40, 0x0c]),
        Buffer.from([0x1f, 0x24, 1, 1]), Buffer.from(l1.padEnd(this.columns), 'latin1'),
        Buffer.from([0x1f, 0x24, 1, 2]), Buffer.from(l2.padEnd(this.columns), 'latin1'),
      ]);
    }
    return Buffer.from(l1 + '\r\n' + l2 + '\r\n', 'latin1');
  }

  /** Left text and right-aligned text on one line. */
  static justify(left: string, right: string, columns = 20): string {
    const l = left.slice(0, Math.max(0, columns - right.length - 1));
    return l + ' '.repeat(Math.max(1, columns - l.length - right.length)) + right;
  }
}
