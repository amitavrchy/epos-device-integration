import net from 'node:net';
import { BaseTransport } from './transport.js';

export interface TcpOptions {
  host: string;
  port: number;
  connectTimeoutMs?: number;
}

/** Raw TCP transport, used for network/Ethernet ESC/POS printers on port 9100 and TCP scales. */
export class TcpTransport extends BaseTransport {
  readonly kind = 'tcp';
  private socket?: net.Socket;

  constructor(private readonly opts: TcpOptions) {
    super();
  }

  get description(): string {
    return 'tcp://' + this.opts.host + ':' + this.opts.port;
  }

  open(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.setState('connecting');
      const socket = new net.Socket();
      this.socket = socket;
      let settled = false;
      socket.setNoDelay(true);
      socket.setTimeout(this.opts.connectTimeoutMs ?? 5000, () => {
        if (!settled) {
          settled = true;
          socket.destroy();
          this.setState('disconnected');
          reject(new Error('TCP connect timeout to ' + this.description));
        }
      });
      socket.once('connect', () => {
        settled = true;
        socket.setTimeout(0);
        this.setState('connected');
        resolve();
      });
      socket.on('data', (chunk) => this.emit('data', chunk));
      socket.on('error', (err) => {
        if (!settled) {
          settled = true;
          this.setState('disconnected');
          reject(err);
        }
      });
      socket.on('close', () => {
        const wasConnected = this.state === 'connected';
        if (this.state !== 'closed') this.setState('disconnected');
        if (wasConnected) this.emit('close', 'socket closed');
      });
      socket.connect(this.opts.port, this.opts.host);
    });
  }

  write(data: Buffer): Promise<void> {
    return new Promise((resolve, reject) => {
      const s = this.socket;
      if (!s || this.state !== 'connected') return reject(new Error('TCP transport not connected: ' + this.description));
      s.write(data, (err) => (err ? reject(err) : resolve()));
    });
  }

  override async close(): Promise<void> {
    const s = this.socket;
    this.setState('closed');
    if (s) {
      await new Promise<void>((r) => {
        s.end(() => r());
        setTimeout(() => { s.destroy(); r(); }, 500).unref();
      });
    }
  }
}
