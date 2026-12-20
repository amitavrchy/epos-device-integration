import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { KitchenOrderBoard } from '../src/kitchen/kitchen-orders.js';
import { PaymentService } from '../src/payments/payment-service.js';
import { MockPaymentAdapter } from '../src/payments/mock-adapter.js';

describe('kitchen order board', () => {
  it('creates, routes by station, changes, bumps per station and recalls', () => {
    const events: string[] = [];
    const board = new KitchenOrderBoard((type) => events.push(type));
    const { created } = board.upsert({ id: 'o1', items: [{ id: 'a', name: 'Burger', quantity: 1, station: 'kitchen' }, { id: 'b', name: 'Cola', quantity: 2, station: 'bar' }] });
    expect(created).toBe(true);
    expect(board.list({ station: 'bar' })[0]!.items.map((i) => i.name)).toEqual(['Cola']);

    const change = board.upsert({ id: 'o1', items: [{ id: 'a', name: 'Burger', quantity: 2, station: 'kitchen' }, { id: 'b', name: 'Cola', quantity: 2, station: 'bar' }] });
    expect(change.created).toBe(false);
    expect(change.order.changes.at(-1)?.detail).toContain('qty 1 -> 2');

    board.setStatus('o1', 'ready', 'kitchen');
    expect(board.get('o1').status).not.toBe('ready');
    board.setStatus('o1', 'bumped', 'kitchen');
    board.setStatus('o1', 'bumped', 'bar');
    expect(board.get('o1').status).toBe('bumped');
    expect(board.list()).toHaveLength(0);

    const recalled = board.recall('o1');
    expect(recalled.status).toBe('recalled');
    expect(board.list()).toHaveLength(1);
    expect(events).toContain('kitchen.order.recalled');
  });

  it('moves tickets or items between stations and summarises open items (F118)', () => {
    const events: string[] = [];
    const board = new KitchenOrderBoard((type) => events.push(type));
    board.upsert({ id: 'm1', items: [{ id: 'a', name: 'Burger', quantity: 2, station: 'kitchen', modifiers: ['Cheese'] }, { id: 'b', name: 'Fries', quantity: 1, station: 'kitchen' }] });
    board.upsert({ id: 'm2', items: [{ id: 'c', name: 'Burger', quantity: 1, station: 'kitchen', modifiers: ['Cheese'] }, { id: 'd', name: 'Burger', quantity: 1, station: 'kitchen' }] });
    const moved = board.moveToStation('m1', 'Grill', ['a']);
    expect(moved.stations.sort()).toEqual(['grill', 'kitchen']);
    expect(moved.stationStatus.grill).toBe('new');
    expect(board.list({ station: 'grill' })[0]!.items.map((i) => i.name)).toEqual(['Burger']);
    expect(events).toContain('kitchen.order.moved');
    expect(() => board.moveToStation('m1', '')).toThrow();
    const sum = board.summary();
    expect(sum[0]).toEqual({ name: 'Burger', modifiers: ['Cheese'], quantity: 3, orders: 2 });
    expect(board.summary('grill')).toEqual([{ name: 'Burger', modifiers: ['Cheese'], quantity: 2, orders: 1 }]);
    board.moveToStation('m2', 'bar');
    expect(board.get('m2').stations).toEqual(['bar']);
    board.setItemDone('m2', 'd', true);
    expect(board.summary('bar')).toEqual([{ name: 'Burger', modifiers: ['Cheese'], quantity: 1, orders: 1 }]);
  });

  it('computes elapsed timer seconds', () => {
    const board = new KitchenOrderBoard();
    const { order } = board.upsert({ id: 't', items: [{ name: 'X', quantity: 1 }] });
    expect(KitchenOrderBoard.elapsedSec(order, Date.parse(order.createdAt) + 65_000)).toBe(65);
  });
});

describe('payment service with mock adapter', () => {
  const setup = () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'epos-pay-')), 'queue.json');
    return new PaymentService(file);
  };

  it('approves, declines and is idempotent by reference', async () => {
    const svc = setup();
    await svc.connect('t1', { adapter: 'mock' });
    const ok = await svc.sale('t1', { adapter: 'mock' }, { reference: 'a', amount: 10, currency: 'USD' });
    expect(ok.status).toBe('approved');
    const again = await svc.sale('t1', { adapter: 'mock' }, { reference: 'a', amount: 10, currency: 'USD' });
    expect(again.id).toBe(ok.id);
    const declined = await svc.sale('t1', { adapter: 'mock' }, { reference: 'b', amount: 10.13, currency: 'USD' });
    expect(declined.status).toBe('declined');
    const refund = await svc.refund('t1', { adapter: 'mock' }, { reference: 'c', amount: 5, currency: 'USD' });
    expect(refund.status).toBe('refunded');
  });

  it('queues offline sales and syncs them later, persisting the queue', async () => {
    const svc = setup();
    await svc.connect('t1', { adapter: 'mock' });
    const adapter = svc.getAdapter('t1', { adapter: 'mock' }) as MockPaymentAdapter;
    adapter.online = false;
    const q = await svc.sale('t1', { adapter: 'mock', offlineQueue: true }, { reference: 'off1', amount: 7, currency: 'USD', allowOffline: true });
    expect(q.status).toBe('queued-offline');
    await expect(svc.sale('t1',{adapter:'mock'},{reference:'big',amount:20.01,allowOffline:true})).rejects.toThrow('limited')
    expect((await svc.syncOffline('t2',{adapter:'mock'})).synced).toBe(0)
    expect(svc.queue.list('queued')).toHaveLength(1);
    await expect(svc.sale('t1', { adapter: 'mock' }, { reference: 'off2', amount: 7, currency: 'USD' })).rejects.toThrow();
    adapter.online = true;
    const sync = await svc.syncOffline('t1', { adapter: 'mock' });
    expect(sync.synced).toBe(1);
    expect(svc.queue.list('queued')).toHaveLength(0);
  });

  it('cancels an in-progress sale', async () => {
    const adapter = new MockPaymentAdapter({ delayMs: 500 });
    await adapter.connect();
    const sale = adapter.sale({ reference: 'x', amount: 3, currency: 'USD' });
    await new Promise((r) => setTimeout(r, 20));
    expect((await adapter.cancel('x')).cancelled).toBe(true);
    await expect(sale).rejects.toThrow('cancelled');
  });

  it('rejects unknown adapters', () => {
    const svc = setup();
    expect(() => svc.getAdapter('t9', { adapter: 'some-processor' })).toThrow(/not registered/);
  });
});

it('limits offline payments to ten inclusive of retries',async()=>{
 const {OfflinePaymentQueue}=await import('../src/payments/payment-service.js')
 const queue=new OfflinePaymentQueue()
 for(let n=0;n<10;n++)queue.add({reference:'r'+n,amount:20})
 queue.add({reference:'r0',amount:20})
 expect(()=>queue.add({reference:'extra',amount:1})).toThrow('queued')
})
