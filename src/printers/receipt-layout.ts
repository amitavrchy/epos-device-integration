import { DIALECTS, EscPosBuilder, type PrinterDialect } from './escpos.js';

export interface ReceiptLineItem {
  name: string;
  quantity: number;
  unitPrice: number;
  total?: number;
  modifiers?: string[];
  note?: string;
  discount?: number;
}

export interface ReceiptTax { name: string; rate?: number; amount: number }
export interface ReceiptPayment { method: string; amount: number; reference?: string; change?: number }

export interface ReceiptData {
  header?: { businessName?: string; addressLines?: string[]; phone?: string; taxNumber?: string };
  title?: string;
  receiptNumber?: string;
  orderNumber?: string;
  table?: string;
  staff?: string;
  customer?: string;
  dateTime?: string;
  items: ReceiptLineItem[];
  subtotal?: number;
  discounts?: Array<{ name: string; amount: number }>;
  serviceCharge?: number;
  taxes?: ReceiptTax[];
  tip?: number;
  total: number;
  payments?: ReceiptPayment[];
  change?: number;
  footerLines?: string[];
  barcode?: string;
  qr?: string;
  currencySymbol?: string;
  openDrawer?: boolean;
}

export interface ReceiptLayoutOptions {
  dialect?: PrinterDialect;
  charsPerLine?: number;
  cut?: boolean;
  drawerPin?: 2 | 5;
}

export function money(n: number, symbol = ''): string {
  const sign = n < 0 ? '-' : '';
  return sign + symbol + Math.abs(n).toFixed(2);
}

/** Two-column line: left text, right text, padded to width. Left text is truncated if needed. */
export function columns(left: string, right: string, width: number): string {
  const maxLeft = Math.max(0, width - right.length - 1);
  const l = left.length > maxLeft ? left.slice(0, maxLeft) : left;
  return l + ' '.repeat(Math.max(1, width - l.length - right.length)) + right;
}

export function center(text: string, width: number): string {
  if (text.length >= width) return text.slice(0, width);
  const pad = Math.floor((width - text.length) / 2);
  return ' '.repeat(pad) + text;
}

export function wrap(text: string, width: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    if (!cur) cur = w;
    else if ((cur + ' ' + w).length <= width) cur += ' ' + w;
    else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  return lines.flatMap((l) => (l.length > width ? l.match(new RegExp('.{1,' + width + '}', 'g')) ?? [l] : [l]));
}

/** Plain-text preview of a receipt (also used for virtual printers and tests). */
export function renderReceiptText(r: ReceiptData, width = 48): string[] {
  const sym = r.currencySymbol ?? '';
  const out: string[] = [];
  const sep = '-'.repeat(width);
  if (r.header?.businessName) out.push(center(r.header.businessName, width));
  for (const a of r.header?.addressLines ?? []) out.push(center(a, width));
  if (r.header?.phone) out.push(center('Tel: ' + r.header.phone, width));
  if (r.header?.taxNumber) out.push(center('Tax No: ' + r.header.taxNumber, width));
  if (r.title) out.push(center(r.title, width));
  out.push(sep);
  if (r.receiptNumber) out.push(columns('Receipt: ' + r.receiptNumber, r.dateTime ?? '', width));
  else if (r.dateTime) out.push(r.dateTime);
  if (r.orderNumber) out.push('Order: ' + r.orderNumber);
  if (r.table) out.push('Table: ' + r.table);
  if (r.staff) out.push('Served by: ' + r.staff);
  if (r.customer) out.push('Customer: ' + r.customer);
  out.push(sep);
  out.push(columns('Item', 'Qty   Price    Total', width));
  for (const it of r.items) {
    const total = it.total ?? it.quantity * it.unitPrice - (it.discount ?? 0);
    const right = String(it.quantity).padStart(3) + ' ' + it.unitPrice.toFixed(2).padStart(7) + ' ' + total.toFixed(2).padStart(8);
    const nameLines = wrap(it.name, Math.max(4, width - right.length - 1));
    out.push(columns(nameLines[0] ?? '', right, width));
    for (const extra of nameLines.slice(1)) out.push('  ' + extra);
    for (const m of it.modifiers ?? []) out.push('  + ' + m);
    if (it.discount) out.push(columns('  Discount', '-' + money(it.discount, sym), width));
    if (it.note) out.push('  Note: ' + it.note);
  }
  out.push(sep);
  if (r.subtotal !== undefined) out.push(columns('Subtotal', money(r.subtotal, sym), width));
  for (const d of r.discounts ?? []) out.push(columns(d.name, '-' + money(d.amount, sym), width));
  if (r.serviceCharge) out.push(columns('Service charge', money(r.serviceCharge, sym), width));
  for (const t of r.taxes ?? []) out.push(columns(t.name + (t.rate !== undefined ? ' (' + t.rate + '%)' : ''), money(t.amount, sym), width));
  if (r.tip) out.push(columns('Tip', money(r.tip, sym), width));
  out.push(columns('TOTAL', money(r.total, sym), width));
  for (const p of r.payments ?? []) {
    out.push(columns(p.method + (p.reference ? ' ' + p.reference : ''), money(p.amount, sym), width));
    if (p.change) out.push(columns('Change', money(p.change, sym), width));
  }
  if (r.change !== undefined && !(r.payments ?? []).some((p) => p.change)) out.push(columns('Change', money(r.change, sym), width));
  out.push(sep);
  for (const f of r.footerLines ?? []) out.push(center(f, width));
  if (r.barcode) out.push(center('[barcode ' + r.barcode + ']', width));
  if (r.qr) out.push(center('[qr ' + r.qr + ']', width));
  return out;
}

/** Build ESC/POS bytes for a receipt. */
export function buildReceipt(r: ReceiptData, opts: ReceiptLayoutOptions = {}): Buffer {
  const profile = DIALECTS[opts.dialect ?? 'escpos-epson'];
  const width = opts.charsPerLine ?? profile.charsPerLine;
  const sym = r.currencySymbol ?? '';
  const p = new EscPosBuilder(profile).init();

  p.align('center');
  if (r.header?.businessName) p.bold(true).size(2, 2).line(r.header.businessName).size(1, 1).bold(false);
  for (const a of r.header?.addressLines ?? []) p.line(a);
  if (r.header?.phone) p.line('Tel: ' + r.header.phone);
  if (r.header?.taxNumber) p.line('Tax No: ' + r.header.taxNumber);
  if (r.title) p.bold(true).line(r.title).bold(false);
  p.align('left').line('-'.repeat(width));
  if (r.receiptNumber) p.line(columns('Receipt: ' + r.receiptNumber, r.dateTime ?? '', width));
  else if (r.dateTime) p.line(r.dateTime);
  if (r.orderNumber) p.line('Order: ' + r.orderNumber);
  if (r.table) p.line('Table: ' + r.table);
  if (r.staff) p.line('Served by: ' + r.staff);
  if (r.customer) p.line('Customer: ' + r.customer);
  p.line('-'.repeat(width));
  p.bold(true).line(columns('Item', 'Qty   Price    Total', width)).bold(false);
  for (const it of r.items) {
    const total = it.total ?? it.quantity * it.unitPrice - (it.discount ?? 0);
    const right = String(it.quantity).padStart(3) + ' ' + it.unitPrice.toFixed(2).padStart(7) + ' ' + total.toFixed(2).padStart(8);
    const nameLines = wrap(it.name, Math.max(4, width - right.length - 1));
    p.line(columns(nameLines[0] ?? '', right, width));
    for (const extra of nameLines.slice(1)) p.line('  ' + extra);
    for (const m of it.modifiers ?? []) p.line('  + ' + m);
    if (it.discount) p.line(columns('  Discount', '-' + money(it.discount, sym), width));
    if (it.note) p.line('  Note: ' + it.note);
  }
  p.line('-'.repeat(width));
  if (r.subtotal !== undefined) p.line(columns('Subtotal', money(r.subtotal, sym), width));
  for (const d of r.discounts ?? []) p.line(columns(d.name, '-' + money(d.amount, sym), width));
  if (r.serviceCharge) p.line(columns('Service charge', money(r.serviceCharge, sym), width));
  for (const t of r.taxes ?? []) p.line(columns(t.name + (t.rate !== undefined ? ' (' + t.rate + '%)' : ''), money(t.amount, sym), width));
  if (r.tip) p.line(columns('Tip', money(r.tip, sym), width));
  p.bold(true).size(1, 2).line(columns('TOTAL', money(r.total, sym), width)).size(1, 1).bold(false);
  for (const pay of r.payments ?? []) {
    p.line(columns(pay.method + (pay.reference ? ' ' + pay.reference : ''), money(pay.amount, sym), width));
    if (pay.change) p.line(columns('Change', money(pay.change, sym), width));
  }
  if (r.change !== undefined && !(r.payments ?? []).some((x) => x.change)) p.line(columns('Change', money(r.change, sym), width));
  p.line('-'.repeat(width));
  p.align('center');
  for (const f of r.footerLines ?? []) p.line(f);
  if (r.barcode) p.barcode(r.barcode, /^\d{12,13}$/.test(r.barcode) ? 'EAN-13' : 'CODE128');
  if (r.qr) { p.feed(1); p.qr(r.qr); }
  p.align('left');
  if (r.openDrawer) p.drawerKick(opts.drawerPin ?? 2);
  p.feed(profile.impact ? 6 : 3);
  if (opts.cut ?? true) p.cut();
  return p.build();
}

export function buildTestPrint(dialect: PrinterDialect, charsPerLine?: number, printerName = 'printer'): Buffer {
  return buildReceipt({
    header: { businessName: 'DEVICE BRIDGE TEST', addressLines: ['ESC/POS test print'] },
    receiptNumber: 'TEST',
    dateTime: new Date().toISOString().replace('T', ' ').slice(0, 19),
    items: [
      { name: 'Test item A', quantity: 1, unitPrice: 1.5 },
      { name: 'Test item with a long name that wraps onto the next line', quantity: 2, unitPrice: 2.25 },
    ],
    subtotal: 6,
    taxes: [{ name: 'Tax', rate: 0, amount: 0 }],
    total: 6,
    payments: [{ method: 'Cash', amount: 10, change: 4 }],
    footerLines: ['Printer: ' + printerName, 'Dialect: ' + dialect, 'If you can read this, printing works'],
    barcode: '2001234567893',
    qr: 'https://example.com/receipt/TEST',
  }, { dialect, charsPerLine });
}
