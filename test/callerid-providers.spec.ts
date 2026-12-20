import { describe, expect, it } from 'vitest';
import { CallerIdParser, normaliseNumber } from '../src/callerid/caller-id.js';
import { OfflinePaymentQueue, PaymentService } from '../src/payments/payment-service.js';
import { PROVIDER_PROFILES } from '../src/payments/provider-adapters.js';

describe('caller ID parser (F181)', () => {
  it('parses the multi-line modem block, split across chunks', () => {
    const p = new CallerIdParser();
    expect(p.feed('RING\r\nDATE = 1220\r\nTIME = 22')).toEqual([]);
    const calls = p.feed('43\r\nNMBR = 07700 900123\r\nNAME = A CUSTOMER\r\n');
    expect(calls).toEqual([{ number: '07700900123', status: 'number', name: 'A CUSTOMER' }]);
  });

  it('parses single-line blocks, withheld and unavailable numbers, and NAME-less records on the next RING', () => {
    const p = new CallerIdParser();
    expect(p.feed('NMBR=+44 20 7946 0000;NAME=SHOP\n')).toEqual([{ number: '+442079460000', status: 'number', name: 'SHOP' }]);
    expect(p.feed('NMBR = P\r\nNAME = P\r\n')).toEqual([{ number: null, status: 'withheld' }]);
    expect(p.feed('NMBR = 5551234\r\n')).toEqual([]);
    expect(p.feed('RING\r\n')).toEqual([{ number: '5551234', status: 'number' }]);
    expect(normaliseNumber('O')).toEqual({ number: null, status: 'unavailable' });
  });
});

describe('provider terminals (F052/F053) and offline limits (F055)', () => {
  it('lists Dejavoo Z/P/QD ranges and third-party providers', () => {
    const dejavoo = PROVIDER_PROFILES.find((p) => p.id === 'dejavoo')!;
    expect(dejavoo.models.map((m) => m.range)).toEqual(['Z series', 'P series', 'QD series']);
    expect(PROVIDER_PROFILES.map((p) => p.id)).toEqual(expect.arrayContaining(['worldpay', 'tyro', 'teya', 'ryft', 'global-payments']));
  });

  it('refuses real provider connections and simulates only when asked', async () => {
    const svc = new PaymentService(undefined);
    await expect(svc.connect('d1', { adapter: 'dejavoo', model: 'Z series' })).rejects.toThrow(/not connected/);
    const status = await svc.status('d1', {});
    expect(status).toMatchObject({ adapter: 'dejavoo', connected: false });

    await svc.connect('d2', { adapter: 'provider', provider: 'tyro', simulate: true });
    const sale = await svc.sale('d2', { adapter: 'provider', provider: 'tyro', simulate: true }, { reference: 's1', amount: 12.5, currency: 'AUD' });
    expect(sale).toMatchObject({ status: 'approved', adapter: 'tyro', terminalId: 'SIM-TYRO' });
    expect(() => svc.getAdapter('d3', { adapter: 'provider', provider: 'nope' })).toThrow(/unknown card provider/);
  });

  it('applies configurable offline limits with spec defaults', () => {
    const q = new OfflinePaymentQueue();
    expect(() => q.add({ reference: 'big', amount: 21, currency: 'GBP' })).toThrow('limited to 20');
    q.add({ reference: 'ok', amount: 30, currency: 'GBP' }, 'd', { maxAmount: 50, maxCount: 1 });
    expect(() => q.add({ reference: 'second', amount: 1, currency: 'GBP' }, 'd', { maxAmount: 50, maxCount: 1 })).toThrow('Sync the 1 queued');
  });
});
