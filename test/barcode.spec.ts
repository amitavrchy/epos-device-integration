import { describe, expect, it } from 'vitest';
import { gs1CheckDigit, isValidGs1, parseBarcode, parseGs1 } from '../src/scanners/barcode.js';
import { WedgeDetector, type KeyStroke } from '../src/scanners/wedge-detector.js';

describe('barcode parsing', () => {
  it('computes and validates GS1 check digits', () => {
    expect(gs1CheckDigit('400638133393')).toBe(1);
    expect(isValidGs1('4006381333931')).toBe(true);
    expect(isValidGs1('4006381333932')).toBe(false);
    expect(isValidGs1('5012345678900')).toBe(true);
  });

  it('parses a plain EAN-13', () => {
    const p = parseBarcode('4006381333931\r');
    expect(p.symbology).toBe('EAN-13');
    expect(p.valid).toBe(true);
    expect(p.lookupCode).toBe('4006381333931');
    expect(p.embedded).toBeUndefined();
  });

  it('flags a bad check digit', () => {
    const p = parseBarcode('4006381333935');
    expect(p.checkDigitValid).toBe(false);
    expect(p.warnings).toContain('check digit mismatch');
  });

  it('extracts embedded weight from prefix 23', () => {
    const p = parseBarcode('2312345012500');
    expect(p.embedded).toEqual({ kind: 'weight', itemCode: '12345', value: 1.25, unit: 'kg' });
    expect(p.lookupCode).toBe('12345');
  });

  it('extracts embedded price from prefix 02 and 20', () => {
    const a = parseBarcode('02' + '54321' + '01299' + String(gs1CheckDigit('025432101299')));
    expect(a.embedded?.kind).toBe('price');
    expect(a.embedded?.value).toBe(12.99);
    expect(a.embedded?.itemCode).toBe('54321');
    const b = parseBarcode('20' + '11111' + '00050' + String(gs1CheckDigit('201111100050')));
    expect(b.embedded?.value).toBe(0.5);
  });

  it('honours custom embedded rules', () => {
    const code = '211234500750' + gs1CheckDigit('211234500750');
    const p = parseBarcode(code, { embeddedRules: [{ prefixes: ['21'], kind: 'weight', itemDigits: 5, valueDigits: 5, divisor: 1000 }] });
    expect(p.embedded).toMatchObject({ kind: 'weight', value: 0.75 });
  });

  it('strips symbology identifiers and detects UPC-A / EAN-8', () => {
    expect(parseBarcode(']E04006381333931').code).toBe('4006381333931');
    expect(parseBarcode('036000291452').symbology).toBe('UPC-A');
    expect(parseBarcode('96385074').symbology).toBe('EAN-8');
  });

  it('parses GS1-128 element strings with separators', () => {
    const gs = String.fromCharCode(29);
    const fields = parseGs1(']C1010501234567890317231225' + gs + '10ABC123');
    expect(fields).toMatchObject({ '01': '05012345678903', '17': '231225', '10': 'ABC123' });
    const p = parseBarcode(']C10105012345678903');
    expect(p.symbology).toBe('GS1-128');
    expect(p.lookupCode).toBe('5012345678903');
  });

  it('treats URLs / long payloads as QR / 2D content', () => {
    const p = parseBarcode('https://example.com/order/123', { symbologyHint: 'QR_CODE' });
    expect(p.symbology).toBe('QR');
    expect(p.lookupCode).toBe('https://example.com/order/123');
  });
});

function trace(text: string, interval: number, start = 0, terminator = 'Enter'): KeyStroke[] {
  const keys: KeyStroke[] = text.split('').map((key, i) => ({ key, t: start + i * interval }));
  keys.push({ key: terminator, t: start + text.length * interval });
  return keys;
}

describe('keyboard wedge detection', () => {
  it('classifies a fast burst ending with Enter as scanner input', () => {
    const r = WedgeDetector.classifyTrace(trace('5012345678900', 8));
    expect(r?.source).toBe('scanner');
    expect(r?.value).toBe('5012345678900');
  });

  it('classifies slow typing as keyboard input', () => {
    const r = WedgeDetector.classifyTrace(trace('5012345678900', 140));
    expect(r?.source).toBe('keyboard');
  });

  it('resets buffer after a long pause', () => {
    const d = new WedgeDetector();
    d.push({ key: 'x', t: 0 });
    const keys = trace('12345678', 5, 2000);
    let res = null;
    for (const k of keys) res = d.push(k) ?? res;
    expect((res as any)?.value).toBe('12345678');
  });

  it('supports Tab suffix and ignores modifier keys', () => {
    const keys = trace('ABC123', 5, 0, 'Tab');
    keys.splice(2, 0, { key: 'Shift', t: keys[2]!.t - 1 });
    expect(WedgeDetector.classifyTrace(keys)?.source).toBe('scanner');
  });
});
