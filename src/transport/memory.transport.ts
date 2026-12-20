import { BaseTransport } from './transport.js';

/**
 * In-memory transport used by virtual devices and tests. Bytes written by the driver are
 * recorded and forwarded to an optional virtual device which may answer with bytes.
 */
export class MemoryTransport extends BaseTransport {
  readonly kind = 'virtual';
  readonly written: Buffer[] = [];
  device?: VirtualByteDevice;
  failWrites = false;

  constructor(readonly name = 'virtual', device?: VirtualByteDevice) {
    super();
    this.device = device;
  }

  get description(): string {
    return 'virtual://' + this.name;
  }

  async open(): Promise<void> {
    this.setState('connecting');
    if (this.device?.failOpen) {
      this.setState('disconnected');
      throw new Error('virtual device ' + this.name + ' refused connection');
    }
    this.device?.attach?.(this);
    this.setState('connected');
  }

  async write(data: Buffer): Promise<void> {
    if (this.state !== 'connected') throw new Error('virtual transport not connected');
    if (this.failWrites) throw new Error('virtual write failure');
    this.written.push(Buffer.from(data));
    this.device?.onWrite?.(data, this);
  }

  /** Simulate the device sending bytes back to the host. */
  receive(data: Buffer | string): void {
    this.emit('data', Buffer.isBuffer(data) ? data : Buffer.from(data, 'latin1'));
  }

  /** Simulate the cable being unplugged. */
  simulateDisconnect(): void {
    this.setState('disconnected');
    this.emit('close', 'simulated disconnect');
  }

  allWritten(): Buffer {
    return Buffer.concat(this.written);
  }

  override async close(): Promise<void> {
    this.setState('closed');
  }
}

export interface VirtualByteDevice {
  failOpen?: boolean;
  attach?(transport: MemoryTransport): void;
  onWrite?(data: Buffer, transport: MemoryTransport): void;
}
