import type { Transport } from '../transport/transport.js';
import { TcpTransport } from '../transport/tcp.transport.js';
import { SerialTransport } from '../transport/serial.transport.js';
import { MemoryTransport } from '../transport/memory.transport.js';
import { ReconnectingConnection, defaultReconnect, type ReconnectOptions } from '../transport/reconnect.js';
import type { BridgeConfig, DeviceConfig, DeviceInfo, DeviceStatus } from './device.types.js';
import { ConfigStore } from '../config/config.store.js';
import { EventBus } from '../events/event-bus.js';
import { Logger } from '../common/logger.js';
import { DeviceError, notFound } from '../common/errors.js';
import { VirtualPoleDisplay, VirtualPrinter, VirtualScale } from '../simulators/virtual-devices.js';
import { DIALECTS, EscPosBuilder, type PrinterDialect } from '../printers/escpos.js';
import { buildReceipt, buildTestPrint, type ReceiptData } from '../printers/receipt-layout.js';
import { buildKitchenTicket, routeKitchenTicket, type KitchenPrinterRoute, type KitchenTicket } from '../printers/kitchen-ticket.js';
import { buildProductLabelSlcs, buildProductLabelZpl, type LabelSize, type ProductLabel } from '../labels/slcs.js';
import { createScaleProtocol, type ScaleProtocol, type WeightReading } from '../scales/scale-protocol.js';
import { PoleDisplayEncoder, type PoleProtocol } from '../display/pole-display.js';
import { CustomerScreenStore, type CustomerScreenState } from '../display/customer-screen.js';
import { PaymentService } from '../payments/payment-service.js';
import { CallerIdParser, type CallEvent } from '../callerid/caller-id.js';
import { parseBarcode, defaultEmbeddedRules, type EmbeddedRule, type ParsedBarcode } from '../scanners/barcode.js';
import { sleep } from '../transport/transport.js';

export interface RuntimeDevice {
  config: DeviceConfig;
  status: DeviceStatus;
  lastError?: string;
  transport?: Transport;
  connection?: ReconnectingConnection;
  virtual?: VirtualPrinter | VirtualScale | VirtualPoleDisplay | MemoryTransport;
  scaleProtocol?: ScaleProtocol;
  lastWeight?: WeightReading;
  pole?: PoleDisplayEncoder;
}

export interface DrawerEvent {
  id: number;
  deviceId: string;
  at: string;
  reason: string;
  staffId?: string;
  method: 'printer-kick' | 'direct-serial' | 'virtual';
  success: boolean;
  error?: string;
}

export interface ScanEvent {
  id: number;
  deviceId?: string;
  at: string;
  source: 'scanner' | 'keyboard' | 'camera' | 'serial' | 'simulator' | 'unknown';
  parsed: ParsedBarcode;
}

const PASSIVE_KINDS = new Set(['hid-keyboard', 'camera', 'browser']);

export class DeviceManager {
  readonly devices = new Map<string, RuntimeDevice>();
  readonly customerScreens = new CustomerScreenStore();
  readonly drawerEvents: DrawerEvent[] = [];
  readonly scanEvents: ScanEvent[] = [];
  private seq = 0;
  private serialScanBuffers = new Map<string, string>();

  constructor(
    readonly store: ConfigStore,
    readonly bus: EventBus,
    readonly payments: PaymentService,
    private readonly log: Logger = new Logger('devices'),
  ) {}

  async start(): Promise<void> {
    for (const cfg of this.store.get().devices) await this.addRuntime(cfg);
  }

  async stop(): Promise<void> {
    for (const rt of this.devices.values()) await rt.connection?.stop();
    this.devices.clear();
  }

  private reconnectOpts(): ReconnectOptions {
    return { ...defaultReconnect, ...this.store.get().reconnect };
  }

  private createVirtual(cfg: DeviceConfig): { transport: MemoryTransport; virtual: RuntimeDevice['virtual'] } {
    let virtual: RuntimeDevice['virtual'];
    if (cfg.type === 'scale') virtual = new VirtualScale();
    else if (cfg.type === 'pole-display') virtual = new VirtualPoleDisplay();
    else if (['receipt-printer', 'kitchen-printer', 'label-printer', 'cash-drawer'].includes(cfg.type)) virtual = new VirtualPrinter();
    const t = new MemoryTransport(cfg.id, virtual && 'onWrite' in virtual ? virtual : undefined);
    if (!virtual) virtual = t;
    return { transport: t, virtual };
  }

  private createTransport(cfg: DeviceConfig): { transport?: Transport; virtual?: RuntimeDevice['virtual'] } {
    const c = cfg.connection;
    switch (c.kind) {
      case 'virtual':
        return this.createVirtual(cfg);
      case 'tcp':
        if (!c.host) throw new DeviceError('device ' + cfg.id + ': tcp connection needs host', 'INVALID_CONFIG');
        return { transport: new TcpTransport({ host: c.host, port: c.port ?? (cfg.type.includes('printer') ? 9100 : 4001) }) };
      case 'serial':
        if (!c.path) throw new DeviceError('device ' + cfg.id + ': serial connection needs path', 'INVALID_CONFIG');
        return { transport: new SerialTransport({ path: c.path, baudRate: c.baudRate, dataBits: c.dataBits, stopBits: c.stopBits, parity: c.parity }) };
      default:
        return {};
    }
  }

  private async addRuntime(cfg: DeviceConfig): Promise<RuntimeDevice> {
    const rt: RuntimeDevice = { config: cfg, status: 'disconnected' };
    this.devices.set(cfg.id, rt);
    if (!cfg.enabled) { rt.status = 'disabled'; return rt; }
    if (PASSIVE_KINDS.has(cfg.connection.kind) || cfg.type === 'kitchen-display' || cfg.type === 'customer-display' || cfg.type === 'scanner') {
      rt.status = 'passive';
      return rt;
    }
    if (cfg.type === 'payment-terminal') {
      try {
        await this.payments.connect(cfg.id, cfg.settings);
        rt.status = 'connected';
      } catch (err) {
        rt.status = 'error';
        rt.lastError = (err as Error).message;
      }
      return rt;
    }
    if (cfg.type === 'cash-drawer' && cfg.connection.kind === 'printer-attached') {
      rt.status = this.devices.get(cfg.connection.printerId ?? '')?.status ?? 'disconnected';
      return rt;
    }
    try {
      const { transport, virtual } = this.createTransport(cfg);
      rt.transport = transport;
      rt.virtual = virtual;
      if (cfg.type === 'scale') rt.scaleProtocol = createScaleProtocol(String(cfg.settings.protocol ?? cfg.driver ?? 'nci-scp01'), cfg.settings);
      if (cfg.type === 'pole-display') rt.pole = new PoleDisplayEncoder({ protocol: (cfg.settings.protocol as PoleProtocol) ?? 'cd5220', columns: Number(cfg.settings.columns ?? 20) });
      if (transport) {
        transport.on('data', (chunk: Buffer) => this.onData(rt, chunk));
        rt.connection = new ReconnectingConnection(transport, this.reconnectOpts(), this.log.child(cfg.id), (connected) => {
          rt.status = connected ? 'connected' : 'disconnected';
          rt.lastError = connected ? undefined : rt.connection?.lastError;
          this.bus.publish('device.status', { id: cfg.id, status: rt.status, error: rt.lastError }, cfg.id);
          this.refreshDrawers();
        });
        rt.status = 'connecting';
        await rt.connection.connect().catch(() => { rt.status = 'disconnected'; rt.lastError = rt.connection?.lastError; });
      }
    } catch (err) {
      rt.status = 'error';
      rt.lastError = (err as Error).message;
    }
    return rt;
  }

  private refreshDrawers(): void {
    for (const rt of this.devices.values()) {
      if (rt.config.type === 'cash-drawer' && rt.config.connection.kind === 'printer-attached') {
        rt.status = rt.config.enabled ? (this.devices.get(rt.config.connection.printerId ?? '')?.status ?? 'disconnected') : 'disabled';
      }
    }
  }

  private onData(rt: RuntimeDevice, chunk: Buffer): void {
    if (rt.config.type === 'scale' && rt.scaleProtocol) {
      for (const reading of rt.scaleProtocol.feed(chunk)) {
        rt.lastWeight = reading;
        this.bus.publish('scale.reading', reading, rt.config.id);
      }
    } else if (rt.config.type === 'caller-id') {
      let parser = this.callerParsers.get(rt.config.id);
      if (!parser) { parser = new CallerIdParser(); this.callerParsers.set(rt.config.id, parser); }
      for (const call of parser.feed(chunk.toString('latin1'))) this.recordCall(call, 'serial', rt.config.id);
    } else if (rt.config.type === 'scanner') {
      const prev = this.serialScanBuffers.get(rt.config.id) ?? '';
      const buf = prev + chunk.toString('latin1');
      const parts = buf.split(/\r\n|\r|\n|\t/);
      this.serialScanBuffers.set(rt.config.id, parts.pop() ?? '');
      for (const p of parts) if (p.trim()) this.recordScan(p, 'serial', rt.config.id);
    } else {
      this.bus.publish('device.data', { hex: chunk.toString('hex') }, rt.config.id);
    }
  }

  // ---------- registry ----------
  list(): DeviceInfo[] {
    this.refreshDrawers();
    return [...this.devices.values()].map((rt) => ({ ...rt.config, status: rt.status, lastError: rt.lastError, transport: rt.transport?.description }));
  }

  get(id: string, type?: DeviceConfig['type'] | DeviceConfig['type'][]): RuntimeDevice {
    const rt = this.devices.get(id);
    if (!rt) throw notFound('device ' + id);
    if (type && !(Array.isArray(type) ? type : [type]).includes(rt.config.type)) {
      throw new DeviceError('device ' + id + ' is a ' + rt.config.type + ', expected ' + String(type), 'WRONG_DEVICE_TYPE');
    }
    return rt;
  }

  firstOfType(type: DeviceConfig['type']): RuntimeDevice {
    const rt = [...this.devices.values()].find((d) => d.config.type === type && d.config.enabled);
    if (!rt) throw notFound('enabled device of type ' + type);
    return rt;
  }

  private async reloadDevice(id: string): Promise<void> {
    const old = this.devices.get(id);
    if (old) { await old.connection?.stop(); this.devices.delete(id); }
    const cfg = this.store.get().devices.find((d) => d.id === id);
    if (cfg) await this.addRuntime(cfg);
  }

  async upsert(cfg: DeviceConfig): Promise<DeviceInfo> {
    this.store.upsertDevice(cfg);
    await this.reloadDevice(cfg.id);
    this.bus.publish('device.config', { action: 'upsert', id: cfg.id }, cfg.id);
    return this.list().find((d) => d.id === cfg.id)!;
  }

  async patch(id: string, patch: Partial<DeviceConfig>): Promise<DeviceInfo> {
    this.store.patchDevice(id, patch);
    await this.reloadDevice(id);
    this.bus.publish('device.config', { action: 'patch', id }, id);
    return this.list().find((d) => d.id === id)!;
  }

  async remove(id: string): Promise<void> {
    this.store.removeDevice(id);
    const rt = this.devices.get(id);
    await rt?.connection?.stop();
    this.devices.delete(id);
    this.bus.publish('device.config', { action: 'remove', id }, id);
  }

  async replaceConfig(cfg: BridgeConfig): Promise<BridgeConfig> {
    const saved = this.store.replace(cfg);
    await this.stop();
    await this.start();
    this.bus.publish('device.config', { action: 'replace' });
    return saved;
  }

  async connect(id: string): Promise<DeviceInfo> {
    const rt = this.get(id);
    if (rt.connection) await rt.connection.connect().catch(() => undefined);
    return this.list().find((d) => d.id === id)!;
  }

  async disconnect(id: string): Promise<DeviceInfo> {
    const rt = this.get(id);
    await rt.connection?.stop();
    if (rt.connection) rt.status = 'disconnected';
    return this.list().find((d) => d.id === id)!;
  }

  async discover(): Promise<Record<string, unknown>> {
    return {
      serialPorts: await SerialTransport.list(),
      configured: this.list(),
      note: 'USB HID keyboard-wedge scanners and browser screens are detected by the till/browser, not by the bridge. Network printers can be added with connection {kind:"tcp", host, port:9100}.',
    };
  }

  private async write(rt: RuntimeDevice, data: Buffer): Promise<void> {
    if (!rt.config.enabled) throw new DeviceError('device ' + rt.config.id + ' is disabled', 'DEVICE_DISABLED', 409);
    if (!rt.connection) throw new DeviceError('device ' + rt.config.id + ' has no writable connection', 'NO_TRANSPORT', 409);
    const ok = await rt.connection.ensureConnected(3000);
    if (!ok) throw new DeviceError('device ' + rt.config.id + ' is offline' + (rt.connection.lastError ? ': ' + rt.connection.lastError : ''), 'DEVICE_OFFLINE', 503);
    try {
      await rt.transport!.write(data);
    } catch (err) {
      rt.lastError = (err as Error).message;
      throw new DeviceError('write to ' + rt.config.id + ' failed: ' + rt.lastError, 'WRITE_FAILED', 502);
    }
  }

  // ---------- caller ID (F181) ----------
  private readonly callerParsers = new Map<string, CallerIdParser>();
  private readonly callEvents: CallEvent[] = [];
  private callSeq = 0;

  recordCall(call: Omit<CallEvent, 'id' | 'at' | 'deviceId' | 'source'>, source: CallEvent['source'], deviceId?: string): CallEvent {
    const device = deviceId ? this.devices.get(deviceId) : [...this.devices.values()].find((d) => d.config.type === 'caller-id');
    const evt: CallEvent = { id: ++this.callSeq, deviceId: device?.config.id ?? deviceId, at: new Date().toISOString(), source, ...call };
    this.callEvents.push(evt);
    if (this.callEvents.length > 100) this.callEvents.shift();
    this.bus.publish('call.incoming', evt, evt.deviceId);
    this.log.info('incoming call', { status: evt.status, source });
    return evt;
  }

  recentCalls(limit = 20): CallEvent[] {
    return this.callEvents.slice(-Math.max(1, Math.min(100, limit))).reverse();
  }

  // ---------- scanners ----------
  recordScan(raw: string, source: ScanEvent['source'] = 'unknown', deviceId?: string): ScanEvent {
    const scanner = deviceId ? this.devices.get(deviceId) : [...this.devices.values()].find((d) => d.config.type === 'scanner');
    const rules = (scanner?.config.settings.embeddedRulesList as EmbeddedRule[] | undefined) ?? defaultEmbeddedRules;
    const parsed = parseBarcode(raw, { embeddedRules: rules });
    const evt: ScanEvent = { id: ++this.seq, deviceId: scanner?.config.id ?? deviceId, at: new Date().toISOString(), source, parsed };
    this.scanEvents.push(evt);
    if (this.scanEvents.length > 500) this.scanEvents.shift();
    this.bus.publish('scan', evt, evt.deviceId);
    this.log.info('scan', { code: parsed.code, symbology: parsed.symbology, source });
    return evt;
  }

  // ---------- printers ----------
  dialectOf(rt: RuntimeDevice): PrinterDialect {
    const d = rt.config.driver as PrinterDialect;
    return d in DIALECTS ? d : rt.config.type === 'kitchen-printer' ? 'bixolon-srp275' : 'escpos-epson';
  }

  async printReceipt(id: string, receipt: ReceiptData): Promise<{ deviceId: string; bytes: number; preview?: string[] }> {
    const rt = this.get(id, 'receipt-printer');
    const dialect = this.dialectOf(rt);
    const bytes = buildReceipt(receipt, { dialect, charsPerLine: rt.config.settings.charsPerLine as number | undefined, cut: rt.config.settings.cut as boolean | undefined });
    await this.write(rt, bytes);
    this.bus.publish('printer.job', { kind: 'receipt', bytes: bytes.length }, id);
    return { deviceId: id, bytes: bytes.length };
  }

  async testPrint(id: string): Promise<{ deviceId: string; bytes: number }> {
    const rt = this.get(id, ['receipt-printer', 'kitchen-printer']);
    const dialect = this.dialectOf(rt);
    const bytes = rt.config.type === 'kitchen-printer'
      ? buildKitchenTicket({ orderId: 'TEST', orderNumber: 'TEST', type: 'new', table: '0', items: [{ name: 'Kitchen printer test', quantity: 1 }], station: (rt.config.settings.stations as string[] | undefined)?.[0] }, { dialect, charsPerLine: rt.config.settings.charsPerLine as number | undefined })
      : buildTestPrint(dialect, rt.config.settings.charsPerLine as number | undefined, rt.config.name);
    await this.write(rt, bytes);
    this.bus.publish('printer.job', { kind: 'test', bytes: bytes.length }, id);
    return { deviceId: id, bytes: bytes.length };
  }

  async printRaw(id: string, data: Buffer): Promise<{ deviceId: string; bytes: number }> {
    const rt = this.get(id);
    await this.write(rt, data);
    return { deviceId: id, bytes: data.length };
  }

  async printKitchenTicket(ticket: KitchenTicket, printerId?: string): Promise<Array<{ printerId: string; items: number; bytes: number; error?: string }>> {
    const printers = [...this.devices.values()].filter((d) => d.config.type === 'kitchen-printer' && d.config.enabled && (!printerId || d.config.id === printerId));
    const routes: KitchenPrinterRoute[] = printers.map((p) => ({ printerId: p.config.id, stations: p.config.settings.stations as string[] | undefined, categories: p.config.settings.categories as string[] | undefined }));
    const routed = printerId && printers.length ? [{ printerId, ticket }] : routeKitchenTicket(ticket, routes);
    const results: Array<{ printerId: string; items: number; bytes: number; error?: string }> = [];
    for (const r of routed) {
      const rt = this.get(r.printerId, 'kitchen-printer');
      const bytes = buildKitchenTicket(r.ticket, { dialect: this.dialectOf(rt), charsPerLine: rt.config.settings.charsPerLine as number | undefined, beep: rt.config.settings.beep as boolean | undefined });
      try {
        await this.write(rt, bytes);
        results.push({ printerId: r.printerId, items: r.ticket.items.length, bytes: bytes.length });
        this.bus.publish('printer.job', { kind: 'kitchen', bytes: bytes.length }, r.printerId);
      } catch (err) {
        results.push({ printerId: r.printerId, items: r.ticket.items.length, bytes: bytes.length, error: (err as Error).message });
      }
    }
    return results;
  }

  async printLabels(id: string, labels: ProductLabel[], language?: 'slcs' | 'zpl'): Promise<{ deviceId: string; labels: number; bytes: number; language: string }> {
    const rt = this.get(id, 'label-printer');
    const s = rt.config.settings;
    const size: LabelSize = { dpi: Number(s.dpi ?? 203), widthMm: Number(s.labelWidthMm ?? 50), heightMm: Number(s.labelHeightMm ?? 30), gapMm: Number(s.gapMm ?? 3) };
    const lang = language ?? ((rt.config.driver === 'zpl' || s.language === 'zpl') ? 'zpl' : 'slcs');
    const buffers = labels.map((l) => (lang === 'zpl' ? buildProductLabelZpl(l) : buildProductLabelSlcs(l, size)));
    const all = Buffer.concat(buffers);
    await this.write(rt, all);
    this.bus.publish('printer.job', { kind: 'label', labels: labels.length, language: lang }, id);
    return { deviceId: id, labels: labels.length, bytes: all.length, language: lang };
  }

  printerOutput(id: string): Record<string, unknown> {
    const rt = this.get(id);
    if (rt.virtual instanceof VirtualPrinter) {
      return { deviceId: id, jobs: rt.virtual.jobs.length, drawerKicks: rt.virtual.drawerKicks, lastJobHex: rt.virtual.lastJob()?.toString('hex'), lastJobPreview: rt.virtual.lastJob() ? VirtualPrinter.preview(rt.virtual.lastJob()!) : undefined, raw: rt.config.type === 'label-printer' ? rt.virtual.lastJob()?.toString('latin1') : undefined };
    }
    throw new DeviceError('device ' + id + ' is not a virtual printer', 'NOT_VIRTUAL');
  }

  // ---------- cash drawer ----------
  async openDrawer(id: string, reason = 'manual', staffId?: string): Promise<DrawerEvent> {
    const rt = this.get(id, 'cash-drawer');
    const pin = (Number(rt.config.settings.pin ?? 2) === 5 ? 5 : 2) as 2 | 5;
    const onTime = Number(rt.config.settings.onTimeMs ?? 50);
    const offTime = Number(rt.config.settings.offTimeMs ?? 500);
    let method: DrawerEvent['method'] = 'virtual';
    let success = true;
    let error: string | undefined;
    try {
      if (rt.config.connection.kind === 'printer-attached') {
        const printer = this.get(rt.config.connection.printerId ?? '', ['receipt-printer', 'kitchen-printer']);
        method = printer.transport?.kind === 'virtual' ? 'virtual' : 'printer-kick';
        await this.write(printer, new EscPosBuilder().drawerKick(pin, onTime, offTime).build());
      } else {
        method = rt.transport?.kind === 'virtual' ? 'virtual' : 'direct-serial';
        // Direct terminal drawer port: send the same ESC/POS pulse; some direct ports expect a different byte sequence,
        // which can be configured with settings.directCommandHex.
        const custom = rt.config.settings.directCommandHex as string | undefined;
        await this.write(rt, custom ? Buffer.from(custom.replace(/\s/g, ''), 'hex') : new EscPosBuilder().drawerKick(pin, onTime, offTime).build());
      }
    } catch (err) {
      success = false;
      error = (err as Error).message;
    }
    const evt: DrawerEvent = { id: ++this.seq, deviceId: id, at: new Date().toISOString(), reason, staffId, method, success, error };
    this.drawerEvents.push(evt);
    if (this.drawerEvents.length > 1000) this.drawerEvents.shift();
    this.bus.publish('drawer.opened', evt, id);
    this.log.info('drawer open', { deviceId: id, reason, success });
    if (!success) throw new DeviceError(error ?? 'drawer open failed', 'DRAWER_FAILED', 503, evt);
    return evt;
  }

  // ---------- scales ----------
  async readWeight(id: string, opts: { requireStable?: boolean; timeoutMs?: number } = {}): Promise<WeightReading> {
    const rt = this.get(id, 'scale');
    const protocol = rt.scaleProtocol ?? createScaleProtocol(String(rt.config.settings.protocol ?? 'nci-scp01'), rt.config.settings);
    rt.scaleProtocol = protocol;
    const requireStable = opts.requireStable ?? true;
    const needed = Math.max(1, Number(rt.config.settings.stableReads ?? 2));
    const deadline = Date.now() + (opts.timeoutMs ?? 4000);
    const cmd = protocol.requestWeight();
    let stableCount = 0;
    let last: WeightReading | undefined;
    let lastSeen: WeightReading | undefined = cmd ? undefined : rt.lastWeight;

    if (!cmd) {
      // continuous output: wait for streamed readings
      while (Date.now() < deadline) {
        if (rt.lastWeight && rt.lastWeight !== lastSeen) {
          lastSeen = rt.lastWeight;
          last = rt.lastWeight;
          if (!requireStable || last.stable) return last;
        }
        await sleep(50);
      }
      if (last) return last;
      throw new DeviceError('no weight received from ' + id, 'SCALE_TIMEOUT', 504);
    }

    while (Date.now() < deadline) {
      const before = rt.lastWeight;
      await this.write(rt, cmd);
      const waitUntil = Math.min(deadline, Date.now() + 800);
      while (rt.lastWeight === before && Date.now() < waitUntil) await sleep(20);
      if (rt.lastWeight && rt.lastWeight !== before) {
        const r = rt.lastWeight;
        last = r;
        if (!requireStable) return r;
        if (r.stable && r.weight !== null) {
          stableCount = last.weight === r.weight ? stableCount + 1 : 1;
          if (stableCount >= needed) return r;
        } else stableCount = 0;
      }
      await sleep(100);
    }
    if (last && !requireStable) return last;
    throw new DeviceError('no stable weight from ' + id + (last ? ' (last: ' + JSON.stringify(last) + ')' : ''), 'SCALE_TIMEOUT', 504, last);
  }

  async scaleCommand(id: string, cmd: 'zero' | 'tare'): Promise<{ sent: boolean }> {
    const rt = this.get(id, 'scale');
    const protocol = rt.scaleProtocol!;
    const bytes = cmd === 'zero' ? protocol.zero?.() : protocol.tare?.();
    if (!bytes) throw new DeviceError(cmd + ' is not supported by protocol ' + protocol.name, 'NOT_SUPPORTED', 400);
    await this.write(rt, bytes);
    return { sent: true };
  }

  setVirtualScale(id: string, weight: number, stable = true, unit?: string): Record<string, unknown> {
    const rt = this.get(id, 'scale');
    if (!(rt.virtual instanceof VirtualScale)) throw new DeviceError('scale ' + id + ' is not virtual', 'NOT_VIRTUAL');
    rt.virtual.setWeight(weight, stable, unit);
    return { deviceId: id, weight, stable };
  }

  // ---------- pole display ----------
  async poleShow(id: string, line1: string, line2 = ''): Promise<{ deviceId: string; lines: [string, string] }> {
    const rt = this.get(id, 'pole-display');
    const enc = rt.pole ?? new PoleDisplayEncoder();
    await this.write(rt, enc.show(line1, line2));
    const lines: [string, string] = [line1.slice(0, enc.columns), line2.slice(0, enc.columns)];
    this.bus.publish('pole.updated', { lines }, id);
    return { deviceId: id, lines };
  }

  async poleClear(id: string): Promise<{ deviceId: string }> {
    const rt = this.get(id, 'pole-display');
    await this.write(rt, (rt.pole ?? new PoleDisplayEncoder()).clear());
    return { deviceId: id };
  }

  poleState(id: string): Record<string, unknown> {
    const rt = this.get(id, 'pole-display');
    if (rt.virtual instanceof VirtualPoleDisplay) return { deviceId: id, lines: rt.virtual.lines, history: rt.virtual.history.slice(-10) };
    return { deviceId: id, note: 'read-back only available for virtual displays' };
  }

  /** Mirror cart totals to every enabled pole display. */
  async mirrorToPoles(state: CustomerScreenState): Promise<void> {
    for (const rt of this.devices.values()) {
      if (rt.config.type !== 'pole-display' || !rt.config.enabled || (state.poleId!==undefined && rt.config.id!==state.poleId)) continue;
      const cols = Number(rt.config.settings.columns ?? 20);
      let l1 = String(state.businessName??rt.config.settings.idleMessage ?? 'Welcome');
      let l2 = state.operator??'';
      if (state.mode !== 'idle') {
        const last = state.items[state.items.length - 1];
        l1 = last ? PoleDisplayEncoder.justify(last.quantity + 'x ' + last.name, (last.total ?? 0).toFixed(2), cols) : 'Items: ' + state.items.length;
        l2 = PoleDisplayEncoder.justify('TOTAL', (state.currency ? state.currency + ' ' : '') + state.total.toFixed(2), cols);
      }
      await this.poleShow(rt.config.id, l1, l2).catch((err) => this.log.warn('pole update failed', { id: rt.config.id, error: (err as Error).message }));
    }
  }
}
