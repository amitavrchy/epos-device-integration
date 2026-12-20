import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DeviceError } from '../common/errors.js';
import { PaymentTerminalError, type PaymentResult, type PaymentTerminalAdapter, type RefundRequest, type SaleRequest } from './payment-adapter.js';
import { MockPaymentAdapter } from './mock-adapter.js';
import { PROVIDER_PROFILES, ProviderTerminalAdapter } from './provider-adapters.js';

export interface QueuedPayment {
  deviceId?:string;
  queueId: string;
  request: SaleRequest;
  queuedAt: string;
  attempts: number;
  lastError?: string;
  result?: PaymentResult;
  state: 'queued' | 'synced' | 'failed';
}

type AdapterFactory = (settings: Record<string, unknown>) => PaymentTerminalAdapter;

/** Stores offline card payments on disk so they survive restarts and can be synced later. */
export class OfflinePaymentQueue {
  private items: QueuedPayment[] = [];

  constructor(private readonly filePath?: string) {
    if (filePath && fs.existsSync(filePath)) {
      try { this.items = JSON.parse(fs.readFileSync(filePath, 'utf8')) as QueuedPayment[]; } catch { this.items = []; }
    }
  }

  private persist(): void {
    if (!this.filePath) return;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(this.items, null, 2));
  }

  /**
   * Store-and-forward (F055). Defaults follow the spec: at most 10 queued payments and 20 (local currency, major
   * units) per payment. Merchants may lower or raise them per terminal (settings.offlineMaxCount /
   * offlineMaxAmount); declined-on-sync risk is borne by the merchant.
   */
  add(request: SaleRequest, deviceId?: string, limits: { maxCount?: number; maxAmount?: number } = {}): QueuedPayment {
    const existing = this.items.find((i) => i.request.reference === request.reference);
    if (existing) return existing;
    const maxAmount = Number.isFinite(limits.maxAmount) && limits.maxAmount! > 0 ? limits.maxAmount! : 20;
    const maxCount = Number.isInteger(limits.maxCount) && limits.maxCount! > 0 ? limits.maxCount! : 10;
    if (!Number.isFinite(request.amount) || request.amount + (request.tip ?? 0) > maxAmount) throw new DeviceError('Offline payments limited to ' + maxAmount + ' per payment', 'OFFLINE_LIMIT', 409);
    if (this.list('queued').length >= maxCount) throw new DeviceError('Sync the ' + maxCount + ' queued payments before taking another', 'OFFLINE_LIMIT', 409);
    const q: QueuedPayment = {deviceId, queueId: randomUUID(), request, queuedAt: new Date().toISOString(), attempts: 0, state: 'queued' };
    this.items.push(q);
    this.persist();
    return q;
  }

  list(state?: QueuedPayment['state']): QueuedPayment[] {
    return this.items.filter((i) => !state || i.state === state);
  }

  update(q: QueuedPayment): void {
    const idx = this.items.findIndex((i) => i.queueId === q.queueId);
    if (idx >= 0) this.items[idx] = q;
    this.persist();
  }
}

export class PaymentService {
  private readonly factories = new Map<string, AdapterFactory>();
  private readonly adapters = new Map<string, PaymentTerminalAdapter>();
  private readonly results = new Map<string, PaymentResult>();
  readonly queue: OfflinePaymentQueue;

  constructor(
    queueFile: string | undefined,
    private readonly emit: (type: string, data: unknown, deviceId?: string) => void = () => undefined,
  ) {
    this.queue = new OfflinePaymentQueue(queueFile);
    this.registerAdapter('mock', () => new MockPaymentAdapter());
    // F052/F053: provider profiles. Inert unless settings.simulate is true (no vendor SDKs or credentials here).
    this.registerAdapter('dejavoo', (st) => new ProviderTerminalAdapter(st, 'dejavoo'));
    this.registerAdapter('provider', (st) => new ProviderTerminalAdapter(st));
  }

  /** Register a processor adapter factory (e.g. a real SDK wrapper) under a name used in device settings.adapter. */
  registerAdapter(name: string, factory: AdapterFactory): void {
    this.factories.set(name, factory);
  }

  adapterNames(): string[] { return [...this.factories.keys()]; }

  providers() { return PROVIDER_PROFILES; }

  getAdapter(deviceId: string, settings: Record<string, unknown> = {}): PaymentTerminalAdapter {
    let a = this.adapters.get(deviceId);
    if (!a) {
      const name = String(settings.adapter ?? 'mock');
      const f = this.factories.get(name);
      if (!f) throw new DeviceError('payment adapter "' + name + '" is not registered. Available: ' + this.adapterNames().join(', '), 'ADAPTER_NOT_FOUND', 501);
      a = f(settings);
      this.adapters.set(deviceId, a);
    }
    return a;
  }

  async connect(deviceId: string, settings: Record<string, unknown>) {
    const a = this.getAdapter(deviceId, settings);
    const s = await a.connect(settings);
    this.emit('payment.terminal.status', s, deviceId);
    return s;
  }

  status(deviceId: string, settings: Record<string, unknown>) {
    return this.getAdapter(deviceId, settings).status();
  }

  async sale(deviceId: string, settings: Record<string, unknown>, req: SaleRequest): Promise<PaymentResult> {
    if (!req?.reference) throw new DeviceError('reference (idempotency key) is required', 'INVALID_PAYMENT');
    if (!(req.amount > 0)) throw new DeviceError('amount must be > 0', 'INVALID_PAYMENT');
    const dup = [...this.results.values()].find((r) => r.reference === req.reference && r.type === 'sale');
    if (dup) return dup;
    const a = this.getAdapter(deviceId, settings);
    try {
      const res = await a.sale({ ...req, currency: req.currency ?? String(settings.currency ?? 'USD') });
      this.results.set(res.id, res);
      this.emit('payment.result', res, deviceId);
      return res;
    } catch (err) {
      if (err instanceof PaymentTerminalError && (err.code === 'OFFLINE' || err.code === 'TIMEOUT' || err.code === 'NOT_CONNECTED')) {
        if (req.allowOffline && settings.offlineQueue !== false) {
          const q = this.queue.add(req, deviceId, { maxCount: Number(settings.offlineMaxCount), maxAmount: Number(settings.offlineMaxAmount) });
          const now = new Date().toISOString();
          const res: PaymentResult = {
            id: q.queueId, reference: req.reference, type: 'sale', status: 'queued-offline', amount: req.amount, tip: req.tip,
            currency: req.currency ?? 'USD', adapter: a.name, offline: true, message: 'Queued offline: ' + err.message, createdAt: q.queuedAt, updatedAt: now,
          };
          this.results.set(res.id, res);
          this.emit('payment.queued', { queue: q, result: res }, deviceId);
          return res;
        }
      }
      if (err instanceof PaymentTerminalError && err.code === 'CANCELLED') {
        const now = new Date().toISOString();
        const res: PaymentResult = { id: randomUUID(), reference: req.reference, type: 'sale', status: 'cancelled', amount: req.amount, currency: req.currency, adapter: a.name, message: err.message, createdAt: now, updatedAt: now };
        this.results.set(res.id, res);
        this.emit('payment.result', res, deviceId);
        return res;
      }
      throw err;
    }
  }

  async refund(deviceId: string, settings: Record<string, unknown>, req: RefundRequest): Promise<PaymentResult> {
    if (!(req?.amount > 0)) throw new DeviceError('amount must be > 0', 'INVALID_PAYMENT');
    const res = await this.getAdapter(deviceId, settings).refund({ ...req, reference: req.reference ?? randomUUID(), currency: req.currency ?? 'USD' });
    this.results.set(res.id, res);
    this.emit('payment.result', res, deviceId);
    return res;
  }

  cancel(deviceId: string, settings: Record<string, unknown>, reference?: string) {
    return this.getAdapter(deviceId, settings).cancel(reference);
  }

  getResult(id: string): PaymentResult {
    const r = this.results.get(id) ?? this.queue.list().find((q) => q.queueId === id)?.result;
    if (!r) throw new DeviceError('payment ' + id + ' not found', 'NOT_FOUND', 404);
    return r;
  }

  listResults(): PaymentResult[] { return [...this.results.values()]; }

  /** Try to process queued offline payments through the terminal. */
  async syncOffline(deviceId: string, settings: Record<string, unknown>): Promise<{ synced: number; failed: number; remaining: number; items: QueuedPayment[] }> {
    const a = this.getAdapter(deviceId, settings);
    let synced = 0;
    let failed = 0;
    for (const q of this.queue.list('queued')) {
      if(q.deviceId&&q.deviceId!==deviceId)continue;
      q.attempts++;
      try {
        const res = await a.sale({ ...q.request, allowOffline: false });
        q.result = { ...res, status: res.status === 'approved' ? 'synced' : res.status, offline: true };
        q.state = res.status === 'approved' ? 'synced' : 'failed';
        if (q.state === 'synced') synced++; else failed++;
        this.results.set(q.queueId, q.result);
        this.emit('payment.synced', { queue: q }, deviceId);
      } catch (err) {
        q.lastError = (err as Error).message;
        failed++;
      }
      this.queue.update(q);
    }
    return { synced, failed, remaining: this.queue.list('queued').length, items: this.queue.list() };
  }
}
