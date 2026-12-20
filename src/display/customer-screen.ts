export type CustomerScreenMode = 'idle' | 'cart' | 'tip' | 'payment' | 'receipt-options' | 'thank-you';

export interface CustomerCartItem {
  name: string;
  quantity: number;
  unitPrice: number;
  total?: number;
  modifiers?: string[];
}

export interface CustomerScreenState {
  mode: CustomerScreenMode;
  poleId?:string|null;
  operator?:string;
  businessName?: string;
  idleMessage?: string;
  currency?: string;
  items: CustomerCartItem[];
  subtotal?: number;
  discount?: number;
  tax?: number;
  total: number;
  tip?: number;
  tipPresets?: number[];
  amountDue?: number;
  paymentStatus?: 'waiting' | 'processing' | 'approved' | 'declined';
  receiptOptions?: Array<'print' | 'email' | 'sms' | 'none'>;
  message?: string;
  updatedAt: string;
  revision: number;
}

export type CustomerScreenAction =
  | { action: 'tip-selected'; tip: number; custom?: boolean }
  | { action: 'receipt-option'; option: 'print' | 'email' | 'sms' | 'none'; destination?: string };

/**
 * Holds the live state of the customer-facing screen. The till pushes cart/total/mode updates;
 * the customer screen subscribes over WebSocket and sends customer actions (tip, receipt choice) back.
 */
export class CustomerScreenStore {
  private states = new Map<string, CustomerScreenState>();

  get(displayId: string, defaults: Partial<CustomerScreenState> = {}): CustomerScreenState {
    let s = this.states.get(displayId);
    if (!s) {
      s = { mode: 'idle', items: [], total: 0, updatedAt: new Date().toISOString(), revision: 0, ...defaults };
      this.states.set(displayId, s);
    }
    return s;
  }

  update(displayId: string, patch: Partial<CustomerScreenState>): CustomerScreenState {
    const cur = this.get(displayId);
    const next: CustomerScreenState = { ...cur, ...patch, updatedAt: new Date().toISOString(), revision: cur.revision + 1 };
    if (patch.items) next.items = patch.items.map((i) => ({ ...i, total: i.total ?? round2(i.quantity * i.unitPrice) }));
    this.states.set(displayId, next);
    return next;
  }

  reset(displayId: string): CustomerScreenState {
    const cur = this.get(displayId);
    return this.update(displayId, { mode: 'idle', items: [], total: 0, subtotal: undefined, discount: undefined, tax: undefined, tip: undefined, amountDue: undefined, paymentStatus: undefined, message: undefined, businessName: cur.businessName });
  }
}

export const round2 = (n: number) => Math.round(n * 100) / 100;
