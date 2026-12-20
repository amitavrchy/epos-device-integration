import { EventEmitter } from 'node:events';

export type TransportState = 'disconnected' | 'connecting' | 'connected' | 'closed';

export interface Transport {
  readonly kind: string;
  readonly description: string;
  readonly state: TransportState;
  open(): Promise<void>;
  write(data: Buffer): Promise<void>;
  close(): Promise<void>;
  on(event: 'data', listener: (chunk: Buffer) => void): this;
  on(event: 'close', listener: (reason?: string) => void): this;
  on(event: 'state', listener: (state: TransportState) => void): this;
  off(event: string, listener: (...args: any[]) => void): this;
}

export abstract class BaseTransport extends EventEmitter implements Transport {
  abstract readonly kind: string;
  abstract readonly description: string;
  state: TransportState = 'disconnected';

  protected setState(state: TransportState): void {
    this.state = state;
    this.emit('state', state);
  }

  abstract open(): Promise<void>;
  abstract write(data: Buffer): Promise<void>;

  async close(): Promise<void> {
    this.setState('closed');
  }
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
