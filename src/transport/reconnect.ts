import type { Transport } from './transport.js';
import { sleep } from './transport.js';
import { Logger } from '../common/logger.js';

export interface ReconnectOptions {
  enabled: boolean;
  initialDelayMs: number;
  maxDelayMs: number;
  /** 0 = retry forever */
  maxAttempts: number;
}

export const defaultReconnect: ReconnectOptions = {
  enabled: true,
  initialDelayMs: 500,
  maxDelayMs: 15000,
  maxAttempts: 0,
};

/**
 * Keeps a transport open: opens it, and when it drops, retries with exponential backoff
 * (doubling capped at maxDelayMs).
 */
export class ReconnectingConnection {
  private attempts = 0;
  private stopped = false;
  private timer?: NodeJS.Timeout;
  private opening?: Promise<void>;
  connectedOnce = false;
  lastError?: string;

  constructor(
    readonly transport: Transport,
    private readonly opts: ReconnectOptions = defaultReconnect,
    private readonly log: Logger = new Logger('reconnect'),
    private readonly onStateChange?: (connected: boolean) => void,
  ) {
    transport.on('close', (reason?: string) => {
      if (this.stopped) return;
      this.log.warn('transport closed', { transport: transport.description, reason });
      this.onStateChange?.(false);
      this.schedule();
    });
  }

  get connected(): boolean {
    return this.transport.state === 'connected';
  }

  async connect(): Promise<void> {
    this.stopped = false;
    if (this.connected) return;
    if (this.opening) return this.opening;
    this.opening = this.transport
      .open()
      .then(() => {
        this.attempts = 0;
        this.connectedOnce = true;
        this.lastError = undefined;
        this.log.info('transport connected', { transport: this.transport.description });
        this.onStateChange?.(true);
      })
      .catch((err: Error) => {
        this.lastError = err.message;
        this.log.warn('transport connect failed', { transport: this.transport.description, error: err.message });
        this.onStateChange?.(false);
        this.schedule();
        throw err;
      })
      .finally(() => {
        this.opening = undefined;
      });
    return this.opening;
  }

  private schedule(): void {
    if (this.stopped || !this.opts.enabled) return;
    if (this.opts.maxAttempts && this.attempts >= this.opts.maxAttempts) return;
    const delay = Math.min(this.opts.maxDelayMs, this.opts.initialDelayMs * 2 ** this.attempts);
    this.attempts++;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.connect().catch(() => undefined);
    }, delay);
    this.timer.unref?.();
  }

  async ensureConnected(timeoutMs = 3000): Promise<boolean> {
    if (this.connected) return true;
    const deadline = Date.now() + timeoutMs;
    this.connect().catch(() => undefined);
    while (!this.connected && Date.now() < deadline) await sleep(50);
    return this.connected;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.transport.close().catch(() => undefined);
  }
}
