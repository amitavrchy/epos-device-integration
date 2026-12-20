import { BaseTransport } from './transport.js';

export interface SerialOptions {
  path: string;
  baudRate?: number;
  dataBits?: 5 | 6 | 7 | 8;
  stopBits?: 1 | 1.5 | 2;
  parity?: 'none' | 'even' | 'odd' | 'mark' | 'space';
}

/**
 * Serial / USB-serial (virtual COM port) transport built on the serialport package.
 * serialport is loaded lazily so the service still starts on machines where the native
 * binding is unavailable (simulators and TCP devices keep working).
 */
export class SerialTransport extends BaseTransport {
  readonly kind = 'serial';
  private port?: any;

  constructor(private readonly opts: SerialOptions) {
    super();
  }

  get description(): string {
    return 'serial://' + this.opts.path + '@' + (this.opts.baudRate ?? 9600);
  }

  async open(): Promise<void> {
    this.setState('connecting');
    let SerialPort: any;
    try {
      ({ SerialPort } = await import('serialport'));
    } catch (err) {
      this.setState('disconnected');
      throw new Error('serialport module unavailable: ' + (err as Error).message);
    }
    await new Promise<void>((resolve, reject) => {
      const port = new SerialPort({
        path: this.opts.path,
        baudRate: this.opts.baudRate ?? 9600,
        dataBits: this.opts.dataBits ?? 8,
        stopBits: this.opts.stopBits ?? 1,
        parity: this.opts.parity ?? 'none',
        autoOpen: false,
      });
      this.port = port;
      port.open((err: Error | null) => {
        if (err) {
          this.setState('disconnected');
          return reject(err);
        }
        this.setState('connected');
        resolve();
      });
      port.on('data', (chunk: Buffer) => this.emit('data', chunk));
      port.on('close', () => {
        const was = this.state === 'connected';
        if (this.state !== 'closed') this.setState('disconnected');
        if (was) this.emit('close', 'serial port closed');
      });
      port.on('error', () => undefined);
    });
  }

  write(data: Buffer): Promise<void> {
    return new Promise((resolve, reject) => {
      const p = this.port;
      if (!p || this.state !== 'connected') return reject(new Error('Serial port not connected: ' + this.description));
      p.write(data, (err: Error | null | undefined) => {
        if (err) return reject(err);
        p.drain((e: Error | null | undefined) => (e ? reject(e) : resolve()));
      });
    });
  }

  override async close(): Promise<void> {
    const p = this.port;
    this.setState('closed');
    if (p?.isOpen) await new Promise<void>((r) => p.close(() => r()));
  }

  static async list(): Promise<Array<Record<string, unknown>>> {
    try {
      const { SerialPort } = await import('serialport');
      return (await SerialPort.list()) as unknown as Array<Record<string, unknown>>;
    } catch (err) {
      return [{ error: 'serialport unavailable: ' + (err as Error).message }];
    }
  }
}
