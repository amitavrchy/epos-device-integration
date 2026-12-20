import { EventEmitter } from 'node:events';

export interface BridgeEvent<T = unknown> {
  type: string;
  ts: string;
  deviceId?: string;
  data: T;
}

/** Central pub/sub. The WebSocket gateway forwards every event to subscribed clients. */
export class EventBus {
  private readonly emitter = new EventEmitter();
  private readonly recent: BridgeEvent[] = [];

  constructor(private readonly historySize = 200) {
    this.emitter.setMaxListeners(0);
  }

  publish<T>(type: string, data: T, deviceId?: string): BridgeEvent<T> {
    const evt: BridgeEvent<T> = { type, ts: new Date().toISOString(), deviceId, data };
    this.recent.push(evt);
    if (this.recent.length > this.historySize) this.recent.shift();
    this.emitter.emit('event', evt);
    return evt;
  }

  subscribe(listener: (evt: BridgeEvent) => void): () => void {
    this.emitter.on('event', listener);
    return () => this.emitter.off('event', listener);
  }

  history(filter?: { types?: string[]; since?: string }): BridgeEvent[] {
    return this.recent.filter((e) => {
      if (filter?.types?.length && !filter.types.some((t) => e.type === t || e.type.startsWith(t + '.'))) return false;
      if (filter?.since && e.ts <= filter.since) return false;
      return true;
    });
  }
}
