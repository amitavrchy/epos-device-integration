import { randomUUID } from 'node:crypto';
import { DeviceError } from '../common/errors.js';

export type KitchenOrderStatus = 'new' | 'preparing' | 'ready' | 'bumped' | 'recalled' | 'cancelled';

export interface KitchenOrderItem {
  id: string;
  name: string;
  quantity: number;
  modifiers?: string[];
  note?: string;
  category?: string;
  station?: string;
  done?: boolean;
  voided?: boolean;
}

export interface KitchenOrder {
  id: string;
  orderNumber?: string;
  serviceType?: string;
  table?: string;
  staff?: string;
  customer?: string;
  notes?: string;
  items: KitchenOrderItem[];
  stations: string[];
  status: KitchenOrderStatus;
  stationStatus: Record<string, KitchenOrderStatus>;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  completedAt?: string;
  recalledAt?: string;
  priority?: number;
  changes: Array<{ at: string; type: string; detail?: string }>;
}

export interface KitchenOrderInput {
  id?: string;
  orderNumber?: string;
  serviceType?: string;
  table?: string;
  staff?: string;
  customer?: string;
  notes?: string;
  priority?: number;
  items: Array<Partial<KitchenOrderItem> & { name: string; quantity: number }>;
}

/**
 * In-memory kitchen display order board with station routing.
 * Emits changes through the callback so the bridge can broadcast them to KDS screens and print tickets.
 */
export class KitchenOrderBoard {
  private orders = new Map<string, KitchenOrder>();

  constructor(private readonly onChange: (type: string, order: KitchenOrder, extra?: Record<string, unknown>) => void = () => undefined) {}

  list(filter: { station?: string; includeCompleted?: boolean } = {}): KitchenOrder[] {
    let list = [...this.orders.values()];
    if (filter.station) list = list.filter((o) => o.stations.includes(filter.station!));
    if (!filter.includeCompleted) list = list.filter((o) => o.status !== 'bumped' && o.status !== 'cancelled');
    return list
      .map((o) => (filter.station ? { ...o, items: o.items.filter((i) => (i.station ?? 'kitchen') === filter.station) } : o))
      .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || a.createdAt.localeCompare(b.createdAt));
  }

  get(id: string): KitchenOrder {
    const o = this.orders.get(id);
    if (!o) throw new DeviceError('kitchen order ' + id + ' not found', 'NOT_FOUND', 404);
    return o;
  }

  /** Create a new order, or apply changes if the id already exists. */
  upsert(input: KitchenOrderInput): { order: KitchenOrder; created: boolean } {
    if (!input || !Array.isArray(input.items)) throw new DeviceError('items array is required', 'INVALID_ORDER');
    const id = input.id ?? randomUUID();
    const existing = this.orders.get(id);
    const now = new Date().toISOString();
    const items: KitchenOrderItem[] = input.items.map((i, idx) => ({
      id: i.id ?? id + '-' + (idx + 1),
      name: i.name,
      quantity: i.quantity,
      modifiers: i.modifiers,
      note: i.note,
      category: i.category,
      station: i.station ?? 'kitchen',
      done: i.done ?? false,
      voided: i.voided ?? false,
    }));
    const stations = [...new Set(items.map((i) => i.station ?? 'kitchen'))];

    if (!existing) {
      const order: KitchenOrder = {
        id, orderNumber: input.orderNumber, serviceType: input.serviceType, table: input.table, staff: input.staff, customer: input.customer,
        notes: input.notes, priority: input.priority, items, stations, status: 'new',
        stationStatus: Object.fromEntries(stations.map((s) => [s, 'new' as KitchenOrderStatus])),
        createdAt: now, updatedAt: now, changes: [{ at: now, type: 'created' }],
      };
      this.orders.set(id, order);
      this.onChange('kitchen.order.created', order);
      return { order, created: true };
    }

    const before = new Map(existing.items.map((i) => [i.id, i]));
    const diffs: string[] = [];
    for (const it of items) {
      const prev = before.get(it.id);
      if (!prev) diffs.push('added ' + it.quantity + ' x ' + it.name);
      else if (prev.quantity !== it.quantity) diffs.push('changed ' + it.name + ' qty ' + prev.quantity + ' -> ' + it.quantity);
      if (prev?.done) it.done = true;
    }
    for (const prev of existing.items) if (!items.some((i) => i.id === prev.id)) diffs.push('removed ' + prev.name);

    const stationStatus = { ...existing.stationStatus };
    for (const s of stations) if (!stationStatus[s]) stationStatus[s] = 'new';
    const updated: KitchenOrder = {
      ...existing,
      orderNumber: input.orderNumber ?? existing.orderNumber,
      serviceType: input.serviceType ?? existing.serviceType,
      table: input.table ?? existing.table,
      staff: input.staff ?? existing.staff,
      customer: input.customer ?? existing.customer,
      notes: input.notes ?? existing.notes,
      priority: input.priority ?? existing.priority,
      items, stations: [...new Set([...existing.stations, ...stations])], stationStatus,
      updatedAt: now,
      changes: [...existing.changes, { at: now, type: 'changed', detail: diffs.join('; ') || 'no item changes' }],
    };
    this.orders.set(id, updated);
    this.onChange('kitchen.order.updated', updated, { diffs });
    return { order: updated, created: false };
  }

  setStatus(id: string, status: KitchenOrderStatus, station?: string): KitchenOrder {
    const o = this.get(id);
    const now = new Date().toISOString();
    if (station) {
      if (!o.stations.includes(station)) throw new DeviceError('order ' + id + ' has no items for station ' + station, 'INVALID_STATION');
      o.stationStatus[station] = status;
      const statuses = o.stations.map((s) => o.stationStatus[s] ?? 'new');
      o.status = statuses.every((s) => s === 'bumped') ? 'bumped' : statuses.every((s) => s === 'ready' || s === 'bumped') ? 'ready' : statuses.some((s) => s === 'preparing') ? 'preparing' : status === 'recalled' ? 'recalled' : o.status === 'recalled' ? 'recalled' : 'new';
      if (station && (status === 'ready' || status === 'bumped')) for (const it of o.items) if ((it.station ?? 'kitchen') === station) it.done = true;
    } else {
      o.status = status;
      for (const s of o.stations) o.stationStatus[s] = status;
      if (status === 'ready' || status === 'bumped') for (const it of o.items) it.done = true;
    }
    if (status === 'preparing' && !o.startedAt) o.startedAt = now;
    if (status === 'bumped' || status === 'ready') o.completedAt = now;
    o.updatedAt = now;
    o.changes.push({ at: now, type: 'status:' + status + (station ? '@' + station : '') });
    this.onChange('kitchen.order.status', o, { station });
    return o;
  }

  /** Bring a bumped/ready order back to the active board. */
  recall(id: string, station?: string): KitchenOrder {
    const o = this.get(id);
    if (!['bumped', 'ready', 'cancelled'].includes(station ? o.stationStatus[station] ?? '' : o.status)) {
      throw new DeviceError('only completed orders can be recalled', 'INVALID_STATE', 409);
    }
    const r = this.setStatus(id, 'recalled', station);
    r.recalledAt = new Date().toISOString();
    r.completedAt = undefined;
    for (const it of r.items) if (!station || (it.station ?? 'kitchen') === station) it.done = false;
    this.onChange('kitchen.order.recalled', r, { station });
    return r;
  }

  setItemDone(id: string, itemId: string, done: boolean): KitchenOrder {
    const o = this.get(id);
    const it = o.items.find((i) => i.id === itemId);
    if (!it) throw new DeviceError('item ' + itemId + ' not found', 'NOT_FOUND', 404);
    it.done = done;
    o.updatedAt = new Date().toISOString();
    this.onChange('kitchen.order.updated', o, { itemId, done });
    return o;
  }

  /** Move a whole ticket, or some of its items, to another station's display (F118). */
  moveToStation(id: string, toStation: string, itemIds?: string[]): KitchenOrder {
    const o = this.get(id);
    const target = String(toStation ?? '').trim().toLowerCase();
    if (!target) throw new DeviceError('toStation is required', 'INVALID_STATION');
    const moving = itemIds?.length ? o.items.filter((i) => itemIds.includes(i.id)) : o.items;
    if (!moving.length) throw new DeviceError('no matching items to move', 'NOT_FOUND', 404);
    const from = [...new Set(moving.map((i) => i.station ?? 'kitchen'))];
    for (const it of moving) it.station = target;
    const stations = [...new Set(o.items.map((i) => i.station ?? 'kitchen'))];
    const now = new Date().toISOString();
    o.stations = stations;
    o.stationStatus = Object.fromEntries(stations.map((s) => [s, s === target && !from.includes(target) ? 'new' : (o.stationStatus[s] ?? 'new')]));
    o.updatedAt = now;
    o.changes.push({ at: now, type: 'moved', detail: moving.length + ' item(s) ' + from.join(',') + ' -> ' + target });
    this.onChange('kitchen.order.moved', o, { from, to: target });
    return o;
  }

  /** Item totals across open tickets (summary view): what still has to be made, per item and modifiers. */
  summary(station?: string): Array<{ name: string; modifiers: string[]; quantity: number; orders: number }> {
    const acc = new Map<string, { name: string; modifiers: string[]; quantity: number; orders: Set<string> }>();
    for (const o of this.list({ station })) {
      for (const it of o.items) {
        if (it.done || it.voided) continue;
        const mods = [...(it.modifiers ?? [])].sort();
        const key = it.name + '|' + mods.join(',');
        const row = acc.get(key) ?? { name: it.name, modifiers: mods, quantity: 0, orders: new Set<string>() };
        row.quantity += it.quantity;
        row.orders.add(o.id);
        acc.set(key, row);
      }
    }
    return [...acc.values()].map((r) => ({ name: r.name, modifiers: r.modifiers, quantity: r.quantity, orders: r.orders.size })).sort((a, b) => b.quantity - a.quantity || a.name.localeCompare(b.name));
  }

  cancel(id: string): KitchenOrder {
    return this.setStatus(id, 'cancelled');
  }

  /** Timers: seconds since the order was created (or since recall). */
  static elapsedSec(o: KitchenOrder, now = Date.now()): number {
    const start = Date.parse(o.recalledAt ?? o.createdAt);
    const end = o.completedAt && o.status !== 'recalled' ? Date.parse(o.completedAt) : now;
    return Math.max(0, Math.round((end - start) / 1000));
  }
}
