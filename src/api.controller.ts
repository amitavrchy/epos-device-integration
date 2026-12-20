import {randomUUID} from 'node:crypto';
import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { BridgeService } from './bridge.service.js';
import { CallerIdParser, normaliseNumber } from './callerid/caller-id.js';
import type { BridgeConfig, DeviceConfig } from './devices/device.types.js';
import type { ReceiptData } from './printers/receipt-layout.js';
import type { KitchenTicket } from './printers/kitchen-ticket.js';
import type { ProductLabel } from './labels/slcs.js';
import type { CustomerScreenState } from './display/customer-screen.js';
import type { KitchenOrderInput, KitchenOrderStatus } from './kitchen/kitchen-orders.js';
import type { RefundRequest, SaleRequest } from './payments/payment-adapter.js';
import { WedgeDetector, type KeyStroke } from './scanners/wedge-detector.js';
import { parseBarcode } from './scanners/barcode.js';
import { DeviceError } from './common/errors.js';

@Controller('api')
export class ApiController {
  constructor(private readonly bridge: BridgeService) {}

  private get m() { return this.bridge.manager; }

  // ----- service -----
  @Get('info')
  info() {
    return {
      service: 'epos-device-integration',
      version: '0.1.0',
      startedAt: this.bridge.startedAt.toISOString(),
      websocket: '/ws',
      paymentAdapters: this.bridge.payments.adapterNames(),
      clients: {
        posFrontend: 'calls scanners, printers, drawer, scale, payments, customer display',
        kitchenDisplay: 'subscribes to kitchen.* events and updates order status',
        backend: 'can read/write peripheral configuration via /api/config',
      },
    };
  }

  @Get('events')
  events(@Query('types') types?: string, @Query('since') since?: string) {
    return this.bridge.bus.history({ types: types ? types.split(',') : undefined, since });
  }

  // ----- configuration / discovery -----
  @Get('config')
  getConfig() { return this.bridge.store.get(); }

  @Put('config')
  putConfig(@Body() body: BridgeConfig) { return this.m.replaceConfig(body); }

  @Get('devices')
  devices(@Query('type') type?: string) {
    const list = this.m.list();
    return type ? list.filter((d) => d.type === type) : list;
  }

  @Get('devices/discover')
  discover() { return this.m.discover(); }

  @Get('devices/:id')
  device(@Param('id') id: string) {
    const d = this.m.list().find((x) => x.id === id);
    if (!d) throw new DeviceError('device ' + id + ' not found', 'NOT_FOUND', 404);
    return d;
  }

  @Post('devices')
  createDevice(@Body() body: DeviceConfig) { return this.m.upsert(body); }

  @Patch('devices/:id')
  patchDevice(@Param('id') id: string, @Body() body: Partial<DeviceConfig>) { return this.m.patch(id, body); }

  @Delete('devices/:id')
  async deleteDevice(@Param('id') id: string) { await this.m.remove(id); return { deleted: id }; }

  @Post('devices/:id/connect')
  connect(@Param('id') id: string) { return this.m.connect(id); }

  @Post('devices/:id/disconnect')
  disconnect(@Param('id') id: string) { return this.m.disconnect(id); }

  // ----- scanners -----
  /** The till posts completed barcode strings (from keyboard-wedge capture, serial scanner or camera). */
  @Post('scanners/scan')
  scan(@Body() body: { code: string; source?: 'scanner' | 'keyboard' | 'camera' | 'serial' | 'simulator'; deviceId?: string }) {
    if (!body?.code) throw new DeviceError('code is required', 'INVALID_SCAN');
    return this.m.recordScan(String(body.code), body.source ?? 'unknown', body.deviceId);
  }

  /** Parse without emitting an event. */
  @Post('scanners/parse')
  parse(@Body() body: { code: string; symbologyHint?: string }) {
    if (!body?.code) throw new DeviceError('code is required', 'INVALID_SCAN');
    return parseBarcode(String(body.code), { symbologyHint: body.symbologyHint });
  }

  /** Classify a keystroke trace as scanner vs manual typing, and emit a scan event. */
  @Post('scanners/keystrokes')
  keystrokes(@Body() body: { keys: KeyStroke[]; deviceId?: string; maxInterKeyMs?: number }) {
    if (!Array.isArray(body?.keys)) throw new DeviceError('keys array is required', 'INVALID_SCAN');
    const result = WedgeDetector.classifyTrace(body.keys, { maxInterKeyMs: body.maxInterKeyMs });
    if (!result) return { result: null, scan: null };
    const scan = this.m.recordScan(result.value, result.source, body.deviceId);
    return { result, scan };
  }

  @Get('scanners/events')
  scanEvents(@Query('limit') limit?: string) {
    return this.m.scanEvents.slice(-(Number(limit) || 50));
  }

  // ----- receipt printers -----
  @Post('printers/:id/receipt')
  receipt(@Param('id') id: string, @Body() body: ReceiptData) {
    if (!body || !Array.isArray(body.items)) throw new DeviceError('receipt.items array is required', 'INVALID_RECEIPT');
    return this.m.printReceipt(id, body);
  }

  @Post('printers/:id/test')
  testPrint(@Param('id') id: string) { return this.m.testPrint(id); }

  @Post('printers/:id/raw')
  raw(@Param('id') id: string, @Body() body: { hex?: string; base64?: string; text?: string }) {
    const data = body?.hex ? Buffer.from(body.hex.replace(/\s/g, ''), 'hex') : body?.base64 ? Buffer.from(body.base64, 'base64') : Buffer.from(body?.text ?? '', 'latin1');
    return this.m.printRaw(id, data);
  }

  /** Inspect what a virtual printer received (development). */
  @Get('printers/:id/output')
  output(@Param('id') id: string) { return this.m.printerOutput(id); }

  // ----- kitchen printers -----
  @Post('kitchen-printers/print')
  kitchenPrint(@Body() body: { ticket: KitchenTicket; printerId?: string }) {
    if (!body?.ticket || !Array.isArray(body.ticket.items)) throw new DeviceError('ticket.items array is required', 'INVALID_TICKET');
    return this.m.printKitchenTicket(body.ticket, body.printerId);
  }

  @Post('kitchen-printers/:id/print')
  kitchenPrintTo(@Param('id') id: string, @Body() body: KitchenTicket) {
    if (!body || !Array.isArray(body.items)) throw new DeviceError('ticket.items array is required', 'INVALID_TICKET');
    return this.m.printKitchenTicket(body, id);
  }

  // ----- label printers -----
  @Post('labels/:id/print')
  labels(@Param('id') id: string, @Body() body: { labels?: ProductLabel[]; label?: ProductLabel; language?: 'slcs' | 'zpl' }) {
    const labels = body?.labels ?? (body?.label ? [body.label] : Array.isArray(body) ? (body as ProductLabel[]) : []);
    if (!labels.length) throw new DeviceError('labels array is required', 'INVALID_LABEL');
    return this.m.printLabels(id, labels, body?.language);
  }

  // ----- cash drawer -----
  @Post('drawers/:id/open')
  openDrawer(@Param('id') id: string, @Body() body: { reason?: string; staffId?: string }) {
    return this.m.openDrawer(id, body?.reason ?? 'manual', body?.staffId);
  }

  @Get('drawers/events')
  drawerEvents(@Query('limit') limit?: string) { return this.m.drawerEvents.slice(-(Number(limit) || 100)); }

  // ----- scales -----
  @Get('scales/:id/weight')
  weight(@Param('id') id: string, @Query('stable') stable?: string, @Query('timeoutMs') timeoutMs?: string) {
    return this.m.readWeight(id, { requireStable: stable !== 'false', timeoutMs: timeoutMs ? Number(timeoutMs) : undefined });
  }

  @Post('scales/:id/zero')
  zero(@Param('id') id: string) { return this.m.scaleCommand(id, 'zero'); }

  @Post('scales/:id/tare')
  tare(@Param('id') id: string) { return this.m.scaleCommand(id, 'tare'); }

  // ----- pole display -----
  @Post('pole-displays/:id/text')
  pole(@Param('id') id: string, @Body() body: { line1: string; line2?: string }) { return this.m.poleShow(id, body?.line1 ?? '', body?.line2 ?? ''); }

  @Post('pole-displays/:id/clear')
  poleClear(@Param('id') id: string) { return this.m.poleClear(id); }

  @Get('pole-displays/:id/state')
  poleState(@Param('id') id: string) { return this.m.poleState(id); }

  // ----- customer facing screen -----
  @Get('customer-display/:id')
  customerState(@Param('id') id: string) { return this.m.customerScreens.get(id); }

  @Put('customer-display/:id')
  async customerUpdate(@Param('id') id: string, @Body() body: Partial<CustomerScreenState>) {
    const state = this.m.customerScreens.update(id, body ?? {});
    this.bridge.bus.publish('customer-display.state', state, id);
    await this.m.mirrorToPoles(state);
    return state;
  }

  @Post('customer-display/:id/reset')
  async customerReset(@Param('id') id: string) {
    const state = this.m.customerScreens.reset(id);
    this.bridge.bus.publish('customer-display.state', state, id);
    await this.m.mirrorToPoles(state);
    return state;
  }

  /** Customer actions from the customer screen (tip selection, receipt option). */
  @Post('customer-display/:id/action')
  customerAction(@Param('id') id: string, @Body() body: Record<string, unknown>) {
    return this.bridge.bus.publish('customer-display.action', { displayId: id, ...(body ?? {}) }, id);
  }

  // ----- kitchen display -----
  @Get('kitchen/orders')
  kitchenOrders(@Query('station') station?: string, @Query('includeCompleted') includeCompleted?: string) {
    return this.bridge.kitchen.list({ station, includeCompleted: includeCompleted === 'true' }).map((o) => ({ ...o, elapsedSec: this.elapsed(o) }));
  }

  private elapsed(o: Parameters<typeof KitchenOrderBoard_elapsed>[0]) { return KitchenOrderBoard_elapsed(o); }

  @Get('kitchen/orders/:id')
  kitchenOrder(@Param('id') id: string) { return this.bridge.kitchen.get(id); }

  /** Send a new order or an order change to the kitchen displays (and optionally print kitchen tickets). */
  @Post('kitchen/orders')
  async sendKitchenOrder(@Body() body: KitchenOrderInput & { printTickets?: boolean }) {
    const { order, created } = this.bridge.kitchen.upsert(body);
    let tickets: unknown;
    if (body.printTickets) {
      tickets = await this.m.printKitchenTicket({
        orderId: order.id, orderNumber: order.orderNumber, type: created ? 'new' : 'change', table: order.table, staff: order.staff,
        serviceType: order.serviceType as KitchenTicket['serviceType'], createdAt: order.updatedAt, notes: order.notes,
        items: order.items.map((i) => ({ name: i.name, quantity: i.quantity, modifiers: i.modifiers, note: i.note, category: i.category, station: i.station, voided: i.voided })),
      });
    }
    return { order, created, tickets };
  }

  @Patch('kitchen/orders/:id')
  updateKitchenOrder(@Param('id') id: string, @Body() body: Omit<KitchenOrderInput, 'id'>) {
    return this.bridge.kitchen.upsert({ ...body, id }).order;
  }

  @Post('kitchen/orders/:id/status')
  @HttpCode(200)
  kitchenStatus(@Param('id') id: string, @Body() body: { status: KitchenOrderStatus; station?: string }) {
    if (!body?.status) throw new DeviceError('status is required', 'INVALID_STATUS');
    return this.bridge.kitchen.setStatus(id, body.status, body.station);
  }

  @Post('kitchen/orders/:id/recall')
  @HttpCode(200)
  kitchenRecall(@Param('id') id: string, @Body() body: { station?: string }) { return this.bridge.kitchen.recall(id, body?.station); }

  @Post('kitchen/orders/:id/items/:itemId')
  @HttpCode(200)
  kitchenItem(@Param('id') id: string, @Param('itemId') itemId: string, @Body() body: { done: boolean }) {
    return this.bridge.kitchen.setItemDone(id, itemId, body?.done ?? true);
  }

  @Post('kitchen/orders/:id/move')
  @HttpCode(200)
  kitchenMove(@Param('id') id: string, @Body() body: { toStation: string; itemIds?: string[] }) {
    return this.bridge.kitchen.moveToStation(id, body?.toStation, body?.itemIds);
  }

  @Get('kitchen/summary')
  kitchenSummary(@Query('station') station?: string) { return this.bridge.kitchen.summary(station); }

  @Delete('kitchen/orders/:id')
  kitchenCancel(@Param('id') id: string) { return this.bridge.kitchen.cancel(id); }

  // ----- payments -----
  @Post('payments/:id/connect')
  payConnect(@Param('id') id: string) { const rt = this.m.get(id, 'payment-terminal'); return this.bridge.payments.connect(id, rt.config.settings); }

  @Get('payments/providers')
  payProviders() { return { adapters: this.bridge.payments.adapterNames(), providers: this.bridge.payments.providers() }; }

  @Get('payments/:id/status')
  payStatus(@Param('id') id: string) { const rt = this.m.get(id, 'payment-terminal'); return this.bridge.payments.status(id, rt.config.settings); }

  private readonly holds=new Map<string,{terminal:string;amount:number;currency:string;captured?:number;order:string}>();
  @Post('payments/:id/hold')
  async holdCard(@Param('id') id:string,@Body() b:{order:string;amount:number;currency:string;cardPresent:boolean}){
    const status=await this.payStatus(id);
    if(status.adapter!=='mock'||!status.online||b.cardPresent!==true||!b.order||!Number.isSafeInteger(b.amount)||b.amount<=0)throw new DeviceError('Present a card on a connected simulator','INVALID_HOLD');
    for(const [reference,h] of this.holds)if(h.order===b.order){
      if(h.terminal!==id||h.amount!==b.amount||h.captured)throw new DeviceError('Card already held','DUPLICATE_HOLD');
      return {reference,amount:h.amount}
    }
    const reference='hold_'+randomUUID();
    this.holds.set(reference,{terminal:id,order:b.order,amount:b.amount,currency:b.currency});
    return {reference,amount:b.amount};
  }

  @Post('payments/:id/capture')
  captureCard(@Param('id') id:string,@Body() b:{reference:string;amount:number;order:string}){
    const h=this.holds.get(b.reference);
    if(!h||h.order!==b.order||h.terminal!==id||!Number.isSafeInteger(b.amount)||b.amount<=0||b.amount>h.amount||(h.captured&&h.captured!==b.amount))throw new DeviceError('Invalid hold or capture amount','INVALID_HOLD');
    h.captured=b.amount;
    return {id:b.reference,processorTransactionId:b.reference,status:'approved',amount:b.amount/100,currency:h.currency,cardLast4:'4242'};
  }

  @Post('payments/:id/sale')
  paySale(@Param('id') id: string, @Body() body: SaleRequest) { const rt = this.m.get(id, 'payment-terminal'); return this.bridge.payments.sale(id, rt.config.settings, body); }

  @Post('payments/:id/refund')
  payRefund(@Param('id') id: string, @Body() body: RefundRequest) { const rt = this.m.get(id, 'payment-terminal'); return this.bridge.payments.refund(id, rt.config.settings, body); }

  @Post('payments/:id/cancel')
  @HttpCode(200)
  payCancel(@Param('id') id: string, @Body() body: { reference?: string }) { const rt = this.m.get(id, 'payment-terminal'); return this.bridge.payments.cancel(id, rt.config.settings, body?.reference); }

  @Get('payments/queue')
  payQueue() { return this.bridge.payments.queue.list(); }

  @Post('payments/:id/sync')
  @HttpCode(200)
  paySync(@Param('id') id: string) { const rt = this.m.get(id, 'payment-terminal'); return this.bridge.payments.syncOffline(id, rt.config.settings); }

  /** Simulator control for the mock terminal: set online/offline. */
  @Post('payments/:id/simulator')
  @HttpCode(200)
  async paySim(@Param('id') id: string, @Body() body: { online: boolean }) {
    const rt = this.m.get(id, 'payment-terminal');
    const adapter = this.bridge.payments.getAdapter(id, rt.config.settings) as { online?: boolean };
    if (typeof adapter.online !== 'boolean') throw new DeviceError('terminal ' + id + ' is not the mock adapter', 'NOT_SIMULATOR');
    adapter.online = !!body?.online;
    return this.bridge.payments.status(id, rt.config.settings);
  }

  @Get('payments/transactions/:paymentId')
  payResult(@Param('paymentId') paymentId: string) { return this.bridge.payments.getResult(paymentId); }

  // ----- caller ID (F181) -----
  @Get('caller-id/calls')
  calls(@Query('limit') limit?: string) { return this.m.recentCalls(limit ? Number(limit) : 20); }

  // ----- simulators -----
  /** Simulate an incoming call: either {number, name} or the raw text a caller ID unit prints ({raw}). */
  @Post('simulators/caller-id')
  simCall(@Body() body: { number?: string; name?: string; raw?: string; deviceId?: string }) {
    if (body?.raw) {
      const parser = new CallerIdParser();
      const calls = [...parser.feed(String(body.raw) + '\n')];
      const tail = parser.flush();
      if (tail) calls.push(tail);
      if (!calls.length) throw new DeviceError('no caller ID block found in raw text', 'INVALID_CALL');
      return calls.map((c) => this.m.recordCall(c, 'simulator', body.deviceId));
    }
    if (body?.number === undefined) throw new DeviceError('number or raw is required', 'INVALID_CALL');
    const parsed = normaliseNumber(String(body.number));
    return [this.m.recordCall(body.name ? { ...parsed, name: String(body.name).slice(0, 60) } : parsed, 'simulator', body.deviceId)];
  }

  @Post('simulators/scan')
  simScan(@Body() body: { code: string; deviceId?: string }) {
    if (!body?.code) throw new DeviceError('code is required', 'INVALID_SCAN');
    return this.m.recordScan(String(body.code), 'simulator', body.deviceId);
  }

  @Post('simulators/scales/:id')
  simScale(@Param('id') id: string, @Body() body: { weight: number; stable?: boolean; unit?: string }) {
    return this.m.setVirtualScale(id, Number(body?.weight ?? 0), body?.stable ?? true, body?.unit);
  }

  @Post('simulators/devices/:id/disconnect')
  @HttpCode(200)
  simDisconnect(@Param('id') id: string) {
    const rt = this.m.get(id);
    const t = rt.transport as { simulateDisconnect?: () => void } | undefined;
    if (!t?.simulateDisconnect) throw new DeviceError('device ' + id + ' is not virtual', 'NOT_VIRTUAL');
    t.simulateDisconnect();
    return { deviceId: id, simulated: 'disconnect' };
  }
}

import { KitchenOrderBoard } from './kitchen/kitchen-orders.js';
const KitchenOrderBoard_elapsed = (o: Parameters<typeof KitchenOrderBoard.elapsedSec>[0]) => KitchenOrderBoard.elapsedSec(o);
