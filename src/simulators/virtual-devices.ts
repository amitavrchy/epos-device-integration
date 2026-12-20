import net from 'node:net';
import type { MemoryTransport, VirtualByteDevice } from '../transport/memory.transport.js';

/** Records everything a virtual printer receives and keeps a latin1 text rendering. */
export class VirtualPrinter implements VirtualByteDevice {
  jobs: Buffer[] = [];
  drawerKicks = 0;

  onWrite(data: Buffer): void {
    this.jobs.push(Buffer.from(data));
    // Count ESC p drawer kicks.
    for (let i = 0; i + 1 < data.length; i++) if (data[i] === 0x1b && data[i + 1] === 0x70) this.drawerKicks++;
  }

  lastJob(): Buffer | undefined { return this.jobs[this.jobs.length - 1]; }

  /** Strip ESC/POS control sequences for a readable preview. */
  static preview(buf: Buffer): string {
    let out = '';
    let i = 0;
    while (i < buf.length) {
      const c = buf[i]!;
      if (c === 0x1b) {
        const n = buf[i + 1];
        if (n === 0x40) i += 2;
        else if (n === 0x70) i += 5;
        else if (n === 0x64 || n === 0x61 || n === 0x45 || n === 0x2d || n === 0x4d || n === 0x74 || n === 0x42) i += n === 0x42 ? 4 : 3;
        else i += 2;
        continue;
      }
      if (c === 0x1d) {
        const n = buf[i + 1];
        if (n === 0x56) { out += '\n[cut]\n'; i += 4; continue; }
        if (n === 0x21 || n === 0x42 || n === 0x68 || n === 0x77 || n === 0x48) { i += 3; continue; }
        if (n === 0x6b) { const len = buf[i + 3] ?? 0; out += '[barcode ' + buf.subarray(i + 4, i + 4 + len).toString('latin1').replace('{B', '') + ']'; i += 4 + len; continue; }
        if (n === 0x28 && buf[i + 2] === 0x6b) {
          const pL = buf[i + 3] ?? 0; const pH = buf[i + 4] ?? 0; const len = pL + pH * 256;
          if (buf[i + 6] === 0x50) out += '[qr ' + buf.subarray(i + 8, i + 5 + len).toString('latin1') + ']';
          i += 5 + len; continue;
        }
        i += 2; continue;
      }
      if (c === 0x10) { i += 3; continue; }
      out += String.fromCharCode(c);
      i++;
    }
    return out;
  }
}

/** Virtual NCI SCP-01 scale. */
export class VirtualScale implements VirtualByteDevice {
  weight = 0;
  unit = 'kg';
  stable = true;
  private transport?: MemoryTransport;

  attach(t: MemoryTransport): void { this.transport = t; }

  setWeight(weight: number, stable = true, unit = this.unit): void {
    this.weight = weight;
    this.stable = stable;
    this.unit = unit;
  }

  onWrite(data: Buffer, t: MemoryTransport): void {
    const cmd = data.toString('latin1').trim().toUpperCase();
    if (cmd === 'W' || cmd === 'H') {
      const w = this.weight.toFixed(3).padStart(7, ' ');
      const s1 = 0x30 | (this.stable ? 0 : 1) | (this.weight === 0 ? 2 : 0);
      const s2 = 0x30;
      const resp = '\n' + w + this.unit + '\r\n' + String.fromCharCode(s1) + String.fromCharCode(s2) + '\r\x03';
      setTimeout(() => t.receive(resp), 5);
    } else if (cmd === 'Z' || cmd === 'T') {
      if (cmd === 'Z') this.weight = 0;
      setTimeout(() => t.receive('\n00\r\x03'), 5);
    }
  }

  /** Push an unsolicited continuous-mode frame. */
  stream(frame: string): void { this.transport?.receive(frame); }
}

/** Virtual pole display that decodes CD5220 / ESC POS text. */
export class VirtualPoleDisplay implements VirtualByteDevice {
  lines: [string, string] = ['', ''];
  history: Array<[string, string]> = [];

  onWrite(data: Buffer): void {
    const s = data.toString('latin1');
    const a = /\x1bQA([^\r]*)\r/.exec(s);
    const b = /\x1bQB([^\r]*)\r/.exec(s);
    if (a || b) {
      this.lines = [(a?.[1] ?? '').trimEnd(), (b?.[1] ?? '').trimEnd()];
    } else if (s.includes('\x1f$')) {
      const parts = s.split(/\x1f\$/);
      const l1 = parts.find((p) => p.startsWith('\x01\x01'))?.slice(2);
      const l2 = parts.find((p) => p.startsWith('\x01\x02'))?.slice(2);
      this.lines = [(l1 ?? '').trimEnd(), (l2 ?? '').trimEnd()];
    } else if (s === '\x0c' || s === '\x1b@\x0c') {
      this.lines = ['', ''];
    } else {
      const [l1 = '', l2 = ''] = s.split(/\r?\n/);
      this.lines = [l1.trim(), l2.trim()];
    }
    this.history.push([...this.lines] as [string, string]);
  }
}

/** TCP server that behaves like a network ESC/POS printer (port 9100 by default) - for development. */
export class TcpPrinterSimulator {
  private server?: net.Server;
  readonly received: Buffer[] = [];
  port = 0;

  start(port = 0, host = '127.0.0.1'): Promise<number> {
    return new Promise((resolve, reject) => {
      const server = net.createServer((socket) => {
        const chunks: Buffer[] = [];
        socket.on('data', (d: Buffer) => chunks.push(d));
        socket.on('end', () => this.received.push(Buffer.concat(chunks)));
        socket.on('close', () => { if (chunks.length) { this.received.push(Buffer.concat(chunks)); chunks.length = 0; } });
        socket.on('error', () => undefined);
      });
      server.on('error', reject);
      server.listen(port, host, () => {
        this.server = server;
        this.port = (server.address() as net.AddressInfo).port;
        resolve(this.port);
      });
    });
  }

  stop(): Promise<void> {
    return new Promise((r) => (this.server ? this.server.close(() => r()) : r()));
  }
}
