export type Symbology =
  | 'EAN-13' | 'EAN-8' | 'UPC-A' | 'UPC-E' | 'ITF-14' | 'CODE-128' | 'CODE-39' | 'QR' | 'DATA-MATRIX' | 'PDF417' | 'GS1-128' | 'UNKNOWN';

export interface EmbeddedRule {
  /** Two (or three) digit prefixes that use this rule, e.g. ['02','20','21']. */
  prefixes: string[];
  kind: 'price' | 'weight';
  /** Digits of the item reference (starts at index 2). */
  itemDigits: number;
  /** Digits of the embedded value. */
  valueDigits: number;
  /** Divisor applied to the embedded value: 100 for price in cents, 1000 for weight in grams -> kg. */
  divisor: number;
  /** Whether the digit before the value is a price/weight check digit (verify it when true). */
  valueCheckDigit?: boolean;
}

/**
 * Default in-store (restricted circulation) rules for EAN-13.
 * GS1 prefixes 02 and 20-29 are reserved for restricted distribution, but WHICH prefixes mean
 * price vs weight and the field layout are set by each retailer/country. These defaults follow the
 * common layout PP IIIII VVVVV C (prefix, 5-digit item, 5-digit value, check digit) and must be
 * configured to match the store's labelling scale.
 */
export const defaultEmbeddedRules: EmbeddedRule[] = [
  { prefixes: ['02', '20', '21', '22'], kind: 'price', itemDigits: 5, valueDigits: 5, divisor: 100 },
  { prefixes: ['23', '24', '25', '26', '27', '28', '29'], kind: 'weight', itemDigits: 5, valueDigits: 5, divisor: 1000 },
];

export interface ParsedBarcode {
  raw: string;
  code: string;
  symbology: Symbology;
  valid: boolean;
  checkDigitValid?: boolean;
  gtin?: string;
  embedded?: {
    kind: 'price' | 'weight';
    itemCode: string;
    /** Price in major currency units, or weight in kg. */
    value: number;
    unit: 'currency' | 'kg';
    valueCheckDigitValid?: boolean;
  };
  /** Lookup key the POS should use to find the product (item code for embedded barcodes). */
  lookupCode: string;
  gs1?: Record<string, string>;
  warnings: string[];
}

/** GS1 modulo-10 check digit for GTIN-8/12/13/14 (weights 3,1,3,1... from the right of the data digits). */
export function gs1CheckDigit(dataDigits: string): number {
  let sum = 0;
  const digits = dataDigits.split('').map(Number).reverse();
  digits.forEach((d, i) => { sum += d * (i % 2 === 0 ? 3 : 1); });
  return (10 - (sum % 10)) % 10;
}

export function isValidGs1(code: string): boolean {
  if (!/^\d+$/.test(code) || code.length < 2) return false;
  return gs1CheckDigit(code.slice(0, -1)) === Number(code.slice(-1));
}

/**
 * Price/weight check digit used by some in-store barcodes (the digit right after the item code).
 * Verify-only; layouts differ between labellers, so it is off by default.
 */
export function embeddedValueCheckDigit(value: string): number {
  // Common 4/5 digit price check scheme (modulo 10, weights vary). Implemented as the GS1 mod-10 variant.
  return gs1CheckDigit(value);
}

const GS = String.fromCharCode(29);

/** Parse GS1 element strings (GS1-128 / GS1 DataMatrix), with or without leading FNC1/symbology identifier. */
export function parseGs1(input: string): Record<string, string> | undefined {
  let s = input;
  if (s.startsWith(']C1') || s.startsWith(']d2') || s.startsWith(']Q3') || s.startsWith(']e0')) s = s.slice(3);
  const fixed: Record<string, number> = { '00': 18, '01': 14, '02': 14, '11': 6, '12': 6, '13': 6, '15': 6, '16': 6, '17': 6, '20': 2 };
  const out: Record<string, string> = {};
  let i = 0;
  let guard = 0;
  while (i < s.length && guard++ < 50) {
    if (s[i] === GS) { i++; continue; }
    const ai2 = s.slice(i, i + 2);
    let ai = ai2;
    let len = fixed[ai2];
    if (len === undefined && /^3[1236]\d\d$/.test(s.slice(i, i + 4))) { ai = s.slice(i, i + 4); len = 6; }
    i += ai.length;
    if (len !== undefined) {
      out[ai] = s.slice(i, i + len);
      i += len;
    } else {
      const end = s.indexOf(GS, i);
      out[ai] = end === -1 ? s.slice(i) : s.slice(i, end);
      i = end === -1 ? s.length : end + 1;
    }
    if (!/^\d+$/.test(ai)) return undefined;
  }
  return Object.keys(out).length ? out : undefined;
}

export function detectSymbology(code: string, hint?: string): Symbology {
  const h = (hint ?? '').toUpperCase();
  if (h.includes('QR')) return 'QR';
  if (h.includes('DATA')) return 'DATA-MATRIX';
  if (h.includes('PDF')) return 'PDF417';
  if (code.startsWith(']C1') || code.startsWith(']d2') || code.startsWith(']Q3')) return 'GS1-128';
  if (/^\d{13}$/.test(code)) return 'EAN-13';
  if (/^\d{12}$/.test(code)) return 'UPC-A';
  if (/^\d{8}$/.test(code)) return 'EAN-8';
  if (/^\d{14}$/.test(code)) return 'ITF-14';
  if (/^https?:\/\//i.test(code) || code.length > 30) return 'QR';
  if (/^[0-9A-Z\-. $/+%]+$/.test(code)) return 'CODE-39';
  return 'CODE-128';
}

export interface ParseOptions {
  embeddedRules?: EmbeddedRule[];
  symbologyHint?: string;
}

export function parseBarcode(raw: string, opts: ParseOptions = {}): ParsedBarcode {
  const warnings: string[] = [];
  let code = raw.replace(/[\r\n\t]+$/g, '').trim();
  // Some scanners prefix a symbology identifier such as ]E0 (EAN-13), ]E4 (EAN-8), ]C0, ]A0.
  const symId = /^\]([A-Za-z]\d)/.exec(code);
  if (symId && !['C1', 'd2', 'Q3', 'e0'].includes(symId[1]!)) code = code.slice(3);

  const symbology = detectSymbology(code, opts.symbologyHint);
  const result: ParsedBarcode = { raw, code, symbology, valid: code.length > 0, lookupCode: code, warnings };

  if (symbology === 'GS1-128') {
    result.gs1 = parseGs1(code);
    if (result.gs1?.['01']) {
      result.gtin = result.gs1['01'];
      result.lookupCode = result.gs1['01'].replace(/^0/, '');
    }
    return result;
  }

  if (['EAN-13', 'EAN-8', 'UPC-A', 'ITF-14'].includes(symbology)) {
    result.checkDigitValid = isValidGs1(code);
    result.valid = result.checkDigitValid;
    if (!result.checkDigitValid) warnings.push('check digit mismatch');
    result.gtin = code.padStart(14, '0');
  }

  if (symbology === 'EAN-13') {
    const rules = opts.embeddedRules ?? defaultEmbeddedRules;
    const rule = rules.find((r) => r.prefixes.includes(code.slice(0, 2)));
    if (rule) {
      const itemCode = code.slice(2, 2 + rule.itemDigits);
      let idx = 2 + rule.itemDigits;
      let valueCheckDigitValid: boolean | undefined;
      if (rule.valueCheckDigit) {
        const vcd = Number(code[idx]);
        idx += 1;
        const valueStr = code.slice(idx, idx + rule.valueDigits - 1);
        valueCheckDigitValid = embeddedValueCheckDigit(valueStr) === vcd;
        const value = Number(valueStr) / rule.divisor;
        result.embedded = { kind: rule.kind, itemCode, value, unit: rule.kind === 'price' ? 'currency' : 'kg', valueCheckDigitValid };
      } else {
        const valueStr = code.slice(idx, idx + rule.valueDigits);
        const value = Number(valueStr) / rule.divisor;
        result.embedded = { kind: rule.kind, itemCode, value, unit: rule.kind === 'price' ? 'currency' : 'kg' };
      }
      result.lookupCode = itemCode;
    }
  }
  return result;
}
