import { randomUUID } from 'node:crypto';
import { PaymentTerminalError, type PaymentResult, type PaymentTerminalAdapter, type RefundRequest, type SaleRequest, type TerminalStatus } from './payment-adapter.js';

export interface MockAdapterOptions {
  /** Simulated processing delay. */
  delayMs?: number;
  /** Amounts ending in these cents are declined, e.g. 13 -> x.13. */
  declineCents?: number[];
}

/**
 * Development simulator for a card terminal. Behaviour:
 * - amount ending .13 -> declined
 * - amount ending .99 -> terminal timeout
 * - while offline, sale throws OFFLINE (the service then queues it if allowed)
 * - cancel() cancels an in-progress sale
 */
export class MockPaymentAdapter implements PaymentTerminalAdapter {
  readonly name = 'mock';
  private connected = false;
  online = true;
  private inProgress?: { reference: string; cancel: () => void };

  constructor(private readonly opts: MockAdapterOptions = {}) {}

  async connect(): Promise<TerminalStatus> {
    this.connected = true;
    return this.status();
  }

  async disconnect(): Promise<void> {
    this.connected = false;
  }

  async status(): Promise<TerminalStatus> {
    return { adapter: this.name, connected: this.connected, online: this.online, terminalId: 'MOCK-TERMINAL-01', model: 'Simulated terminal' };
  }

  private async process(req: { reference: string; amount: number; currency: string }, type: 'sale' | 'refund', tip?: number): Promise<PaymentResult> {
    if (!this.connected) throw new PaymentTerminalError('terminal not connected', 'NOT_CONNECTED');
    if (!this.online) throw new PaymentTerminalError('processor unreachable', 'OFFLINE');
    const now = new Date().toISOString();
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, this.opts.delayMs ?? 50);
      this.inProgress = { reference: req.reference, cancel: () => { clearTimeout(timer); reject(new PaymentTerminalError('cancelled on terminal', 'CANCELLED')); } };
    }).finally(() => { this.inProgress = undefined; });

    const cents = Math.round(req.amount * 100) % 100;
    if (cents === 99) throw new PaymentTerminalError('terminal timeout', 'TIMEOUT');
    const declined = (this.opts.declineCents ?? [13]).includes(cents);
    return {
      id: randomUUID(),
      reference: req.reference,
      type,
      status: declined ? 'declined' : type === 'refund' ? 'refunded' : 'approved',
      amount: req.amount,
      tip,
      currency: req.currency,
      adapter: this.name,
      terminalId: 'MOCK-TERMINAL-01',
      processorTransactionId: 'mock_' + randomUUID().slice(0, 8),
      authCode: declined ? undefined : String(Math.floor(100000 + Math.random() * 900000)),
      cardBrand: 'VISA',
      cardLast4: '4242',
      entryMode: 'contactless',
      message: declined ? 'Declined by simulator (amount ends in .13)' : undefined,
      createdAt: now,
      updatedAt: new Date().toISOString(),
    };
  }

  sale(req: SaleRequest): Promise<PaymentResult> {
    return this.process(req, 'sale', req.tip);
  }

  refund(req: RefundRequest): Promise<PaymentResult> {
    return this.process(req, 'refund');
  }

  async cancel(reference?: string): Promise<{ cancelled: boolean; message?: string }> {
    if (this.inProgress && (!reference || this.inProgress.reference === reference)) {
      this.inProgress.cancel();
      return { cancelled: true };
    }
    return { cancelled: false, message: 'no transaction in progress' };
  }
}
