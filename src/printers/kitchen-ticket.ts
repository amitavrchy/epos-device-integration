import { DIALECTS, EscPosBuilder, type PrinterDialect } from './escpos.js';
import { center, columns, wrap } from './receipt-layout.js';

export interface KitchenTicketItem {
  name: string;
  quantity: number;
  modifiers?: string[];
  note?: string;
  category?: string;
  station?: string;
  /** Marks an item removed/voided after the order was sent. */
  voided?: boolean;
}

export interface KitchenTicket {
  orderId: string;
  orderNumber?: string;
  type?: 'new' | 'change' | 'void' | 'reprint';
  serviceType?: 'dine-in' | 'takeaway' | 'delivery' | 'collection';
  table?: string;
  staff?: string;
  customer?: string;
  covers?: number;
  createdAt?: string;
  station?: string;
  items: KitchenTicketItem[];
  notes?: string;
}

export function renderKitchenTicketText(t: KitchenTicket, width = 40): string[] {
  const out: string[] = [];
  const banner = t.type === 'void' ? '*** VOID ***' : t.type === 'change' ? '*** ORDER CHANGE ***' : t.type === 'reprint' ? '*** REPRINT ***' : '*** NEW ORDER ***';
  out.push(center(banner, width));
  if (t.station) out.push(center('Station: ' + t.station, width));
  out.push('='.repeat(width));
  out.push(columns('Order: ' + (t.orderNumber ?? t.orderId), t.serviceType ?? '', width));
  if (t.table) out.push('Table: ' + t.table + (t.covers ? '  Covers: ' + t.covers : ''));
  if (t.staff) out.push('Staff: ' + t.staff);
  if (t.customer) out.push('Customer: ' + t.customer);
  out.push('Time: ' + (t.createdAt ?? new Date().toISOString()).replace('T', ' ').slice(0, 19));
  out.push('-'.repeat(width));
  for (const it of t.items) {
    const prefix = (it.voided ? 'VOID ' : '') + it.quantity + ' x ';
    const lines = wrap(it.name, width - prefix.length);
    out.push(prefix + (lines[0] ?? ''));
    for (const l of lines.slice(1)) out.push(' '.repeat(prefix.length) + l);
    for (const m of it.modifiers ?? []) out.push(' '.repeat(prefix.length) + '+ ' + m);
    if (it.note) out.push(' '.repeat(prefix.length) + '* ' + it.note);
  }
  if (t.notes) { out.push('-'.repeat(width)); out.push('NOTE: ' + t.notes); }
  out.push('='.repeat(width));
  return out;
}

export function buildKitchenTicket(t: KitchenTicket, opts: { dialect?: PrinterDialect; charsPerLine?: number; beep?: boolean } = {}): Buffer {
  const dialect = opts.dialect ?? 'bixolon-srp275';
  const profile = DIALECTS[dialect];
  const width = opts.charsPerLine ?? profile.charsPerLine;
  const p = new EscPosBuilder(profile).init();
  const lines = renderKitchenTicketText(t, width);
  // Large banner and items for readability on impact printers.
  p.align('center').bold(true).size(2, 2).line(lines[0]!).size(1, 1).bold(false).align('left');
  let i = 1;
  if (t.station) { p.align('center').line(lines[1]!).align('left'); i = 2; }
  for (; i < lines.length; i++) {
    const l = lines[i]!;
    const isItem = /^\s*(VOID )?\d+ x /.test(l);
    if (isItem) p.bold(true).size(1, 2).line(l).size(1, 1).bold(false);
    else p.line(l);
  }
  if (opts.beep ?? true) p.beep(2, 3);
  p.feed(profile.impact ? 4 : 2);
  p.cut();
  return p.build();
}

export interface KitchenPrinterRoute {
  printerId: string;
  /** Stations this printer serves. Empty = all stations. */
  stations?: string[];
  /** Product categories this printer serves. Empty = all categories. */
  categories?: string[];
}

/** Split a ticket across kitchen printers by station and/or category. */
export function routeKitchenTicket(ticket: KitchenTicket, routes: KitchenPrinterRoute[]): Array<{ printerId: string; ticket: KitchenTicket }> {
  const result: Array<{ printerId: string; ticket: KitchenTicket }> = [];
  for (const route of routes) {
    const items = ticket.items.filter((it) => {
      const station = it.station ?? ticket.station;
      const stationOk = !route.stations?.length || (station !== undefined && route.stations.includes(station));
      const categoryOk = !route.categories?.length || (it.category !== undefined && route.categories.includes(it.category));
      return stationOk && categoryOk;
    });
    if (items.length) result.push({ printerId: route.printerId, ticket: { ...ticket, items } });
  }
  return result;
}
