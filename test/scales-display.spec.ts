import { describe, expect, it } from 'vitest';
import { NciScp01Protocol, RegexScaleProtocol, createScaleProtocol } from '../src/scales/scale-protocol.js';
import { PoleDisplayEncoder } from '../src/display/pole-display.js';
import { VirtualPoleDisplay, VirtualScale } from '../src/simulators/virtual-devices.js';
import { MemoryTransport } from '../src/transport/memory.transport.js';
import { CustomerScreenStore } from '../src/display/customer-screen.js';

describe('NCI SCP-01 scale protocol', () => {
  it('requests weight with W CR', () => {
    expect(new NciScp01Protocol().requestWeight().toString('latin1')).toBe('W\r');
  });

  it('parses a stable weight response', () => {
    const p = new NciScp01Protocol();
    const r = p.feed(Buffer.from('\n  1.250kg\r\n00\r\x03', 'latin1'));
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ weight: 1.25, unit: 'kg', stable: true });
  });

  it('parses split frames and motion status', () => {
    const p = new NciScp01Protocol();
    expect(p.feed(Buffer.from('\n  0.5', 'latin1'))).toHaveLength(0);
    const r = p.feed(Buffer.from('00kg\r\n10\r\x03', 'latin1'));
    expect(r[0]).toMatchObject({ weight: 0.5, stable: false });
  });

  it('reports over capacity', () => {
    const p = new NciScp01Protocol();
    const r = p.feed(Buffer.from('\n^^^^^^kg\r\n20\r\x03', 'latin1'));
    expect(r[0]?.weight).toBeNull();
    expect(r[0]?.overCapacity).toBe(true);
  });

  it('virtual scale answers W with SCP-01 frames', async () => {
    const scale = new VirtualScale();
    scale.setWeight(2.5);
    const t = new MemoryTransport('s', scale);
    await t.open();
    const chunks: Buffer[] = [];
    t.on('data', (c) => chunks.push(c));
    await t.write(Buffer.from('W\r'));
    await new Promise((r) => setTimeout(r, 20));
    const readings = new NciScp01Protocol().feed(Buffer.concat(chunks));
    expect(readings[0]).toMatchObject({ weight: 2.5, stable: true });
  });
});

describe('configurable scale parser', () => {
  it('parses continuous ASCII frames with stable flag', () => {
    const p = createScaleProtocol('continuous-ascii');
    const r = p.feed(Buffer.from('ST,GS,+001.234kg\r\nUS,GS,+001.200kg\r\n', 'latin1'));
    expect(r[0]).toMatchObject({ weight: 1.234, unit: 'kg', stable: true });
    expect(r[1]).toMatchObject({ weight: 1.2, stable: false });
    expect(p.requestWeight()).toBeNull();
  });

  it('uses custom regex and request command', () => {
    const p = new RegexScaleProtocol({ requestCommand: '\\x05', pattern: '^(?<weight>\\d+)$', multiplier: 0.001, defaultUnit: 'kg' });
    expect(p.requestWeight()?.toString('hex')).toBe('05');
    expect(p.feed(Buffer.from('0750\r'))[0]).toMatchObject({ weight: 0.75, unit: 'kg' });
  });
});

describe('pole display', () => {
  it('encodes CD5220 lines', () => {
    const enc = new PoleDisplayEncoder({ protocol: 'cd5220', columns: 20 });
    expect(enc.show('Hello', 'World').toString('latin1')).toBe('\x0c\x1bQAHello\r\x1bQBWorld\r');
  });

  it('virtual display decodes CD5220 and ESC/POS output', async () => {
    const d = new VirtualPoleDisplay();
    const t = new MemoryTransport('p', d);
    await t.open();
    await t.write(new PoleDisplayEncoder({ protocol: 'cd5220' }).show('1x Latte  4.50', 'TOTAL     4.50'));
    expect(d.lines).toEqual(['1x Latte  4.50', 'TOTAL     4.50']);
    await t.write(new PoleDisplayEncoder({ protocol: 'escpos' }).show('A', 'B'));
    expect(d.lines).toEqual(['A', 'B']);
  });

  it('justifies left/right text', () => {
    expect(PoleDisplayEncoder.justify('TOTAL', '4.50', 20)).toBe('TOTAL           4.50');
  });
});

describe('customer screen store', () => {
  it('tracks revisions and computes line totals', () => {
    const s = new CustomerScreenStore();
    const a = s.update('d1', { mode: 'cart', items: [{ name: 'Tea', quantity: 3, unitPrice: 1.5 }], total: 4.5 });
    expect(a.revision).toBe(1);
    expect(a.items[0]!.total).toBe(4.5);
    const b = s.reset('d1');
    expect(b.mode).toBe('idle');
    expect(b.revision).toBe(2);
  });
});
