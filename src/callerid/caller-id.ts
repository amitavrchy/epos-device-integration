/**
 * Caller ID (F181) for USB caller ID units and voice modems connected between the phone line and the till.
 *
 * Most USB caller ID boxes and voice modems (after `AT+VCID=1` / `AT#CID=1`) present a virtual serial port and print
 * the line's caller ID block as text after the first ring, for example:
 *
 *   RING
 *   DATE = 1220
 *   TIME = 2243
 *   NMBR = 07700900123
 *   NAME = A CUSTOMER
 *
 * Some units send one line instead: `NMBR=07700900123;NAME=A CUSTOMER`. Withheld numbers are reported as `P`
 * (private) and unavailable numbers as `O` (out of area). This parser accepts both layouts. It is verified against
 * the bridge simulator only; physical caller ID units have not been tested.
 */
export interface CallEvent {
  id: number;
  deviceId?: string;
  at: string;
  /** Digits and leading + only, or null when withheld/unavailable. */
  number: string | null;
  name?: string;
  status: 'number' | 'withheld' | 'unavailable';
  source: 'serial' | 'simulator';
}

export type ParsedCall = Omit<CallEvent, 'id' | 'at' | 'deviceId' | 'source'>;

const FIELD = /^\s*(DATE|TIME|NMBR|NAME|DDN_NMBR|MESG)\s*=\s*(.*)$/i;

export function normaliseNumber(raw: string): ParsedCall {
  const v = raw.trim();
  if (/^P$|^PRIVATE$|^WITHHELD$/i.test(v)) return { number: null, status: 'withheld' };
  if (!v || /^O$|^OUT[- ]OF[- ]AREA$|^UNAVAILABLE$/i.test(v)) return { number: null, status: 'unavailable' };
  const digits = v.replace(/[^\d+]/g, '').replace(/(?!^)\+/g, '');
  if (digits.replace('+', '').length < 3 || digits.replace('+', '').length > 20) return { number: null, status: 'unavailable' };
  return { number: digits, status: 'number' };
}

/** Streaming parser: feed raw serial text, receive completed calls. */
export class CallerIdParser {
  private buffer = '';
  private current: Record<string, string> = {};

  feed(chunk: string): ParsedCall[] {
    this.buffer += chunk;
    const lines = this.buffer.split(/\r\n|\r|\n/);
    this.buffer = lines.pop() ?? '';
    const out: ParsedCall[] = [];
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      if (/^RING$/i.test(line)) {
        const done = this.flush();
        if (done) out.push(done);
        continue;
      }
      // Single-line layout: NMBR=...;NAME=...
      const parts = line.includes(';') ? line.split(';') : [line];
      let matched = false;
      for (const part of parts) {
        const m = FIELD.exec(part);
        if (!m) continue;
        matched = true;
        const key = (m[1] ?? '').toUpperCase();
        if (key === 'NMBR' && this.current.NMBR !== undefined) {
          const done = this.flush();
          if (done) out.push(done);
        }
        this.current[key] = (m[2] ?? '').trim();
      }
      // A NAME (or a single-line block) completes the record; units that omit NAME complete on the next RING/flush.
      if (matched && (this.current.NAME !== undefined || parts.length > 1) && this.current.NMBR !== undefined) {
        const done = this.flush();
        if (done) out.push(done);
      }
    }
    return out;
  }

  /** Emit a pending record (call after an idle timeout, or on the next RING). */
  flush(): ParsedCall | undefined {
    const c = this.current;
    this.current = {};
    if (c.NMBR === undefined) return undefined;
    const parsed = normaliseNumber(c.NMBR);
    const name = c.NAME && !/^[PO]$/i.test(c.NAME) ? c.NAME.slice(0, 60) : undefined;
    return name ? { ...parsed, name } : parsed;
  }
}
