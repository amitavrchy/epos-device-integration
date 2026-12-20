import { describe, expect, it } from 'vitest';
import { DIALECTS, EscPosBuilder } from '../src/printers/escpos.js';
import { buildReceipt, columns, renderReceiptText, buildTestPrint } from '../src/printers/receipt-layout.js';
import { buildKitchenTicket, renderKitchenTicketText, routeKitchenTicket } from '../src/printers/kitchen-ticket.js';
import { buildProductLabelSlcs, buildProductLabelZpl, mmToDots } from '../src/labels/slcs.js';
import { VirtualPrinter } from '../src/simulators/virtual-devices.js';

const receipt = {
  header: { businessName: 'Demo Cafe' },
  receiptNumber: 'R-100',
  items: [{ name: 'Latte', quantity: 2, unitPrice: 3.5 }, { name: 'Very long product name that should wrap to the next line', quantity: 1, unitPrice: 4 }],
  subtotal: 11,
  taxes: [{ name: 'VAT', rate: 10, amount: 1.1 }],
  total: 12.1,
  payments: [{ method: 'Cash', amount: 15, change: 2.9 }],
  barcode: '2001234567893',
  qr: 'https://example.com/r/100',
};

describe('ESC/POS', () => {
  it('builds init, alignment, size and cut commands', () => {
    const b = new EscPosBuilder().init().align('center').bold(true).size(2, 2).line('Hi').cut();
    const hex = b.build().toString('hex');
    expect(hex.startsWith('1b40')).toBe(true);
    expect(hex).toContain('1b6101');
    expect(hex).toContain('1b4501');
    expect(hex).toContain('1d2111');
    expect(hex.endsWith('1d564203')).toBe(true);
  });

  it('encodes drawer kick pulse timing (t x 2ms)', () => {
    expect(new EscPosBuilder().drawerKick(2, 50, 500).build().toString('hex')).toBe('1b700019fa');
    expect(new EscPosBuilder().drawerKick(5, 100, 200).build().toString('hex')).toBe('1b70013264');
  });

  it('feeds instead of cutting on impact printers', () => {
    const hex = new EscPosBuilder(DIALECTS['bixolon-srp275']).cut().build().toString('hex');
    expect(hex).toBe('1b6406');
  });

  it('renders receipt layout with totals and payments', () => {
    const lines = renderReceiptText(receipt, 48);
    const text = lines.join('\n');
    expect(text).toContain('Demo Cafe');
    expect(text).toMatch(/TOTAL\s+12\.10/);
    expect(text).toMatch(/VAT \(10%\)\s+1\.10/);
    expect(text).toMatch(/Change\s+2\.90/);
    expect(lines.every((l) => l.length <= 48)).toBe(true);
  });

  it('produces receipt bytes containing barcode and QR commands', () => {
    const bytes = buildReceipt(receipt, { dialect: 'escpos-pos80' });
    const preview = VirtualPrinter.preview(bytes);
    expect(preview).toContain('[barcode 2001234567893]');
    expect(preview).toContain('[qr https://example.com/r/100]');
    expect(preview).toContain('[cut]');
  });

  it('builds a test print for each dialect', () => {
    for (const d of Object.keys(DIALECTS) as Array<keyof typeof DIALECTS>) {
      expect(buildTestPrint(d).length).toBeGreaterThan(100);
    }
  });

  it('formats columns', () => {
    expect(columns('A', '1.00', 10)).toBe('A     1.00');
  });
});

describe('kitchen tickets', () => {
  const ticket = {
    orderId: 'o1', orderNumber: '42', table: '7',
    items: [
      { name: 'Burger', quantity: 2, station: 'kitchen', modifiers: ['No onion'] },
      { name: 'Cola', quantity: 1, station: 'bar' },
      { name: 'Steak', quantity: 1, station: 'grill' },
    ],
  };

  it('renders ticket text', () => {
    const text = renderKitchenTicketText(ticket).join('\n');
    expect(text).toContain('NEW ORDER');
    expect(text).toContain('2 x Burger');
    expect(text).toContain('+ No onion');
  });

  it('routes items to printers by station', () => {
    const routed = routeKitchenTicket(ticket, [
      { printerId: 'kp-kitchen', stations: ['kitchen', 'grill'] },
      { printerId: 'kp-bar', stations: ['bar'] },
      { printerId: 'kp-dessert', stations: ['dessert'] },
    ]);
    expect(routed.map((r) => r.printerId)).toEqual(['kp-kitchen', 'kp-bar']);
    expect(routed[0]!.ticket.items.map((i) => i.name)).toEqual(['Burger', 'Steak']);
  });

  it('builds impact printer bytes with beep', () => {
    const bytes = buildKitchenTicket(ticket, { dialect: 'bixolon-srp275' });
    expect(bytes.toString('hex')).toContain('1b42');
    expect(bytes.toString('latin1')).toContain('2 x Burger');
  });
});

describe('labels', () => {
  it('generates SLCS for Bixolon DX220', () => {
    const out = buildProductLabelSlcs({ name: 'Tea', barcode: '5012345678900', price: 2.5, copies: 3 }, { dpi: 203, widthMm: 50, heightMm: 30, gapMm: 3 }).toString('latin1');
    expect(out.startsWith('CB\r\nSW400\r\nSL240,24,0\r\n')).toBe(true);
    expect(out).toContain("B116,");
    expect(out).toContain(",7,2,4,");
    expect(out).toContain("'501234567890'");
    expect(out.endsWith('P1,3\r')).toBe(true);
    expect(mmToDots(25.4, 203)).toBe(203);
  });

  it('escapes quotes in SLCS text', () => {
    const out = buildProductLabelSlcs({ name: "Bob's Tea", barcode: 'ABC123' }, { dpi: 203, widthMm: 50, heightMm: 30, gapMm: 3 }).toString('latin1');
    expect(out).toContain("Bob\\'s Tea");
    expect(out).toContain(',1,2,4,');
  });

  it('generates optional ZPL', () => {
    const out = buildProductLabelZpl({ name: 'Tea', barcode: '5012345678900', price: 2 }).toString();
    expect(out).toContain('^XA');
    expect(out).toContain('^XZ');
  });
});
