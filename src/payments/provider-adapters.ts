import { MockPaymentAdapter } from './mock-adapter.js';
import { PaymentTerminalError, type PaymentResult, type PaymentTerminalAdapter, type RefundRequest, type SaleRequest, type TerminalStatus } from './payment-adapter.js';

/**
 * Third-party card terminal profiles (F052 Dejavoo, F053 third-party card integrations).
 *
 * Each provider needs its own SDK or cloud terminal API, merchant credentials and certification before it can take
 * real payments. None of that is available here, so these adapters are deliberately inert: they report
 * NOT_CONNECTED with the missing prerequisite, unless the device is put in `simulate: true` mode, in which case they
 * behave like the mock terminal (approve, decline on .13, timeout on .99, offline queue) while carrying the
 * provider's name and model so the till flow, tender recording and PSP references can be exercised end to end.
 * No provider endpoint is contacted by this repository.
 */
export interface ProviderProfile {
  id: string;
  name: string;
  /** Model ranges a merchant can pick; connectivity varies by model and must be confirmed with the provider. */
  models: Array<{ range: string; connections: Array<'ethernet' | 'wifi' | 'cellular' | 'usb' | 'bluetooth'> }>;
  regions: string[];
  requires: string[];
}

const SDK = ['provider SDK or cloud terminal API', 'merchant account and credentials', 'integration certification'];

export const PROVIDER_PROFILES: ProviderProfile[] = [
  {
    id: 'dejavoo',
    name: 'Dejavoo',
    models: [
      { range: 'Z series', connections: ['ethernet', 'wifi'] },
      { range: 'P series', connections: ['ethernet', 'wifi'] },
      { range: 'QD series', connections: ['ethernet', 'wifi'] },
    ],
    regions: ['US'],
    requires: ['Dejavoo payment app on the terminal', ...SDK],
  },
  ...[
    ['global-payments', 'Global Payments', ['UK', 'US', 'IE']],
    ['worldpay', 'Worldpay', ['UK', 'US']],
    ['tyro', 'Tyro', ['AU']],
    ['westpac', 'Westpac', ['AU']],
    ['lloyds', 'Lloyds Cardnet', ['UK']],
    ['teya', 'Teya', ['UK', 'IE']],
    ['optomany', 'Optomany', ['UK']],
    ['evo', 'EVO Payments', ['UK', 'US', 'IE']],
    ['international-bancard', 'International Bancard', ['US']],
    ['ryft', 'Ryft', ['UK']],
  ].map(([id, name, regions]) => ({
    id: id as string,
    name: name as string,
    models: [{ range: 'Provider-supplied terminal', connections: ['ethernet', 'wifi'] as Array<'ethernet' | 'wifi'> }],
    regions: regions as string[],
    requires: SDK,
  })),
];

export class ProviderTerminalAdapter implements PaymentTerminalAdapter {
  readonly name: string;
  private readonly profile: ProviderProfile;
  private readonly simulate: boolean;
  private readonly mock = new MockPaymentAdapter();

  constructor(private readonly settings: Record<string, unknown> = {}, fixedProvider?: string) {
    const id = String(fixedProvider ?? settings.provider ?? '');
    const profile = PROVIDER_PROFILES.find((p) => p.id === id);
    if (!profile) throw new PaymentTerminalError('unknown card provider "' + id + '". Known: ' + PROVIDER_PROFILES.map((p) => p.id).join(', '), 'ERROR');
    this.profile = profile;
    this.name = profile.id;
    this.simulate = settings.simulate === true;
  }

  /** Exposed so the bridge's simulator endpoint can toggle connectivity on simulated provider terminals. */
  get online(): boolean { return this.mock.online; }
  set online(v: boolean) { this.mock.online = v; }

  private unavailable(): never {
    // ERROR (not NOT_CONNECTED) so the offline queue never stores payments for a terminal that cannot exist yet.
    throw new PaymentTerminalError(this.profile.name + ' is not connected: needs ' + this.profile.requires.join(', '), 'ERROR');
  }

  private tag(r: PaymentResult): PaymentResult {
    return { ...r, adapter: this.name, terminalId: 'SIM-' + this.profile.id.toUpperCase() };
  }

  async connect(): Promise<TerminalStatus> {
    if (!this.simulate) this.unavailable();
    await this.mock.connect();
    return this.status();
  }

  async disconnect(): Promise<void> { await this.mock.disconnect(); }

  async status(): Promise<TerminalStatus> {
    const model = String(this.settings.model ?? this.profile.models[0]?.range ?? 'terminal');
    if (!this.simulate) return { adapter: this.name, connected: false, online: false, model, message: 'Needs ' + this.profile.requires.join(', ') };
    const s = await this.mock.status();
    return { ...s, adapter: this.name, terminalId: 'SIM-' + this.profile.id.toUpperCase(), model: model + ' (simulated)' };
  }

  async sale(req: SaleRequest): Promise<PaymentResult> {
    if (!this.simulate) this.unavailable();
    return this.tag(await this.mock.sale(req));
  }

  async refund(req: RefundRequest): Promise<PaymentResult> {
    if (!this.simulate) this.unavailable();
    return this.tag(await this.mock.refund(req));
  }

  async cancel(reference?: string) {
    if (!this.simulate) this.unavailable();
    return this.mock.cancel(reference);
  }
}
