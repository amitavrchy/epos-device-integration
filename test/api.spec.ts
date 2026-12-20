import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { WebSocket } from 'ws';
import { TcpPrinterSimulator } from '../src/simulators/virtual-devices.js';

let app: INestApplication;
let base: string;
let wsBase: string;

async function api(method: string, url: string, body?: unknown) {
  const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = await res.json().catch(() => null);
  return { status: res.status, body: json as any };
}

function wsCollect(query = '') {
  const ws = new WebSocket(wsBase + '/ws' + query);
  const messages: any[] = [];
  ws.on('message', (d) => messages.push(JSON.parse(d.toString())));
  const open = new Promise<void>((r) => ws.on('open', () => r()));
  return { ws, messages, open };
}

const waitFor = async (fn: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!fn() && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
  return fn();
};

beforeAll(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epos-bridge-'));
  process.env.DATA_DIR = dir;
  process.env.DEVICE_CONFIG = path.join(dir, 'devices.json');
  process.env.LOG_SILENT = '1';
  const { createApp } = await import('../src/app.factory.js');
  app = await createApp({ logger: false });
  await app.listen(0, '127.0.0.1');
  const port = (app.getHttpServer().address() as AddressInfo).port;
  base = 'http://127.0.0.1:' + port;
  wsBase = 'ws://127.0.0.1:' + port;
});

afterAll(async () => {
  await app?.close();
});

describe('device bridge API', () => {
  it('reports health and default virtual devices', async () => {
    const h = await api('GET', '/health');
    expect(h.body.status).toBe('ok');
    const d = await api('GET', '/api/devices');
    expect(d.body.map((x: any) => x.type)).toEqual(expect.arrayContaining(['scanner', 'receipt-printer', 'kitchen-printer', 'label-printer', 'cash-drawer', 'scale', 'pole-display', 'customer-display', 'kitchen-display', 'payment-terminal']));
  });

  it('emits scan events over HTTP and WebSocket', async () => {
    const c = wsCollect('?topics=scan');
    await c.open;
    const r = await api('POST', '/api/scanners/scan', { code: '2312345012500', source: 'scanner' });
    expect(r.body.parsed.embedded).toMatchObject({ kind: 'weight', value: 1.25 });
    expect(await waitFor(() => c.messages.some((m) => m.type === 'scan'))).toBe(true);
    c.ws.close();
  });

  it('prints a receipt and opens the drawer on the virtual printer', async () => {
    const p = await api('POST', '/api/printers/receipt-1/receipt', { items: [{ name: 'Tea', quantity: 1, unitPrice: 2 }], total: 2 });
    expect(p.status).toBe(201);
    const t = await api('POST', '/api/printers/receipt-1/test');
    expect(t.body.bytes).toBeGreaterThan(50);
    const d = await api('POST', '/api/drawers/drawer-1/open', { reason: 'no sale', staffId: 's1' });
    expect(d.body.success).toBe(true);
    const out = await api('GET', '/api/printers/receipt-1/output');
    expect(out.body.drawerKicks).toBe(1);
    const events = await api('GET', '/api/drawers/events');
    expect(events.body.at(-1)).toMatchObject({ reason: 'no sale', staffId: 's1' });
  });

  it('prints over TCP port (network printer simulator)', async () => {
    const sim = new TcpPrinterSimulator();
    const port = await sim.start(0);
    const created = await api('POST', '/api/devices', { id: 'net-printer', name: 'Network printer', type: 'receipt-printer', driver: 'escpos-epson', connection: { kind: 'tcp', host: '127.0.0.1', port } });
    expect(created.body.status).toBe('connected');
    const r = await api('POST', '/api/printers/net-printer/receipt', { items: [{ name: 'Soup', quantity: 1, unitPrice: 5 }], total: 5 });
    expect(r.status).toBe(201);
    await api('DELETE', '/api/devices/net-printer');
    await new Promise((res) => setTimeout(res, 100));
    expect(sim.received.length).toBeGreaterThan(0);
    expect(sim.received[0]!.toString('latin1')).toContain('Soup');
    await sim.stop();
  });

  it('routes kitchen tickets to kitchen printers by station', async () => {
    const r = await api('POST', '/api/kitchen-printers/print', { ticket: { orderId: 'k1', items: [{ name: 'Pizza', quantity: 1, station: 'kitchen' }, { name: 'Beer', quantity: 1, station: 'bar' }] } });
    expect(r.body).toHaveLength(1);
    expect(r.body[0]).toMatchObject({ printerId: 'kitchen-printer-1', items: 1 });
  });

  it('prints labels', async () => {
    const r = await api('POST', '/api/labels/label-1/print', { labels: [{ name: 'Mug', barcode: '5012345678900', price: 6 }] });
    expect(r.body).toMatchObject({ labels: 1, language: 'slcs' });
  });

  it('reads a stable weight from the virtual scale', async () => {
    await api('POST', '/api/simulators/scales/scale-1', { weight: 0.75, stable: true });
    const r = await api('GET', '/api/scales/scale-1/weight');
    expect(r.body).toMatchObject({ weight: 0.75, stable: true, unit: 'kg' });
  });

  it('updates the customer screen and mirrors to the pole display', async () => {
    const c = wsCollect('?topics=customer-display');
    await c.open;
    const r = await api('PUT', '/api/customer-display/customer-screen-1', { mode: 'cart', currency: 'USD', items: [{ name: 'Cake', quantity: 2, unitPrice: 3 }], total: 6 });
    expect(r.body.revision).toBeGreaterThan(0);
    expect(await waitFor(() => c.messages.some((m) => m.type === 'customer-display.state'))).toBe(true);
    const pole = await api('GET', '/api/pole-displays/pole-1/state');
    expect(pole.body.lines[0]).toContain('2x Cake');
    expect(pole.body.lines[1]).toContain('6.00');
    c.ws.send(JSON.stringify({ type: 'customer-action', action: 'tip-selected', tip: 1 }));
    await api('POST', '/api/customer-display/customer-screen-1/reset');
    c.ws.close();
  });

  it('sends kitchen orders to station subscribers and handles status/recall', async () => {
    const c = wsCollect();
    await c.open;
    c.ws.send(JSON.stringify({ type: 'subscribe', topics: ['kitchen'], station: 'bar' }));
    expect(await waitFor(() => c.messages.some((m) => m.type === 'kitchen.snapshot'))).toBe(true);
    await api('POST', '/api/kitchen/orders', { id: 'ko1', items: [{ name: 'Soup', quantity: 1, station: 'kitchen' }] });
    await api('POST', '/api/kitchen/orders', { id: 'ko2', items: [{ name: 'Juice', quantity: 1, station: 'bar' }] });
    await waitFor(() => c.messages.some((m) => m.type === 'kitchen.order.created'));
    const created = c.messages.filter((m) => m.type === 'kitchen.order.created');
    expect(created.map((m) => m.data.order.id)).toEqual(['ko2']);
    const bar = await api('GET', '/api/kitchen/orders?station=bar');
    expect(bar.body.map((o: any) => o.id)).toContain('ko2');
    await api('POST', '/api/kitchen/orders/ko2/status', { status: 'bumped' });
    const rec = await api('POST', '/api/kitchen/orders/ko2/recall', {});
    expect(rec.body.status).toBe('recalled');
    c.ws.close();
  });

  it('simulates a card-present hold and one partial capture',async()=>{
    const base='/api/payments/terminal-1'
    const hold=await api('POST',base+'/hold',{order:'order-a',amount:5000,currency:'USD',cardPresent:true})
    expect(hold.body.reference).toMatch(/^hold_/)
    const payload={order:'order-a',amount:3500,reference:hold.body.reference}
    const capture=await api('POST',base+'/capture',payload)
    expect(capture.body.amount).toBe(35)
    expect((await api('POST',base+'/capture',{...payload,amount:4500})).body.status).not.toBe('approved')
  })

  it('handles card payments including offline queue', async () => {
    const ok = await api('POST', '/api/payments/terminal-1/sale', { reference: 'p1', amount: 12, currency: 'USD' });
    expect(ok.body.status).toBe('approved');
    await api('POST', '/api/payments/terminal-1/simulator', { online: false });
    const q = await api('POST', '/api/payments/terminal-1/sale', { reference: 'p2', amount: 8, currency: 'USD', allowOffline: true });
    expect(q.body.status).toBe('queued-offline');
    await api('POST', '/api/payments/terminal-1/simulator', { online: true });
    const s = await api('POST', '/api/payments/terminal-1/sync');
    expect(s.body.synced).toBe(1);
  });

  it('reconnects a virtual device after a simulated disconnect', async () => {
    await api('POST', '/api/simulators/devices/receipt-1/disconnect');
    const ok = await waitFor(() => false, 100) || true;
    void ok;
    let status = '';
    const end = Date.now() + 5000;
    while (Date.now() < end) {
      status = (await api('GET', '/api/devices/receipt-1')).body.status;
      if (status === 'connected') break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(status).toBe('connected');
  });

  it('returns structured errors', async () => {
    const r = await api('GET', '/api/devices/nope');
    expect(r.status).toBe(404);
    expect(r.body.error).toBe('NOT_FOUND');
  });
});
