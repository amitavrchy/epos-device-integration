import type { IncomingMessage } from 'node:http';
import { WebSocket, type RawData } from 'ws';
import { WebSocketGateway, type OnGatewayConnection, type OnGatewayDisconnect, type OnGatewayInit } from '@nestjs/websockets';
import { BridgeService } from '../bridge.service.js';
import type { BridgeEvent } from './event-bus.js';

interface ClientState { topics: string[]; station?: string; displayId?: string }

/**
 * WebSocket endpoint ws://host:4100/ws
 * Client -> server messages (JSON):
 *   { "type": "subscribe", "topics": ["scan", "kitchen", "customer-display", "scale", "payment", "device", "drawer"] }
 *   { "type": "customer-action", "displayId": "customer-screen-1", "action": "tip-selected", "tip": 2 }
 *   { "type": "ping" }
 * Server -> client: BridgeEvent objects { type, ts, deviceId?, data }.
 * Optional query ?topics=scan,kitchen to subscribe on connect.
 */
@WebSocketGateway({ path: '/ws' })
export class EventsGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  private readonly clients = new Map<WebSocket, ClientState>();

  constructor(private readonly bridge: BridgeService) {}

  afterInit(): void {
    this.bridge.bus.subscribe((evt) => this.broadcast(evt));
  }

  handleConnection(client: WebSocket, req: IncomingMessage): void {
    const url = new URL(req.url ?? '/ws', 'http://localhost');
    const topics = (url.searchParams.get('topics') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    this.clients.set(client, { topics, station: url.searchParams.get('station') ?? undefined, displayId: url.searchParams.get('displayId') ?? undefined });
    client.send(JSON.stringify({ type: 'hello', ts: new Date().toISOString(), data: { service: 'epos-device-integration', topics } }));
    client.on('message', (raw: RawData) => this.onMessage(client, raw.toString()));
  }

  handleDisconnect(client: WebSocket): void {
    this.clients.delete(client);
  }

  private onMessage(client: WebSocket, text: string): void {
    let msg: any;
    try { msg = JSON.parse(text); } catch { client.send(JSON.stringify({ type: 'error', ts: new Date().toISOString(), data: { message: 'invalid JSON' } })); return; }
    const state = this.clients.get(client);
    if (!state) return;
    if (msg.type === 'subscribe') {
      state.topics = Array.isArray(msg.topics) ? msg.topics.map(String) : [];
      if (msg.station) state.station = String(msg.station);
      if (msg.displayId) state.displayId = String(msg.displayId);
      client.send(JSON.stringify({ type: 'subscribed', ts: new Date().toISOString(), data: { topics: state.topics, station: state.station } }));
      if (state.topics.some((t) => t === 'customer-display' || t === '*')) {
        const id = state.displayId ?? 'customer-screen-1';
        client.send(JSON.stringify({ type: 'customer-display.state', ts: new Date().toISOString(), deviceId: id, data: this.bridge.manager.customerScreens.get(id) }));
      }
      if (state.topics.some((t) => t === 'kitchen' || t === '*')) {
        client.send(JSON.stringify({ type: 'kitchen.snapshot', ts: new Date().toISOString(), data: { orders: this.bridge.kitchen.list({ station: state.station }) } }));
      }
    } else if (msg.type === 'customer-action') {
      const displayId = String(msg.displayId ?? state.displayId ?? 'customer-screen-1');
      this.bridge.bus.publish('customer-display.action', { displayId, action: msg.action, tip: msg.tip, option: msg.option, destination: msg.destination }, displayId);
    } else if (msg.type === 'ping') {
      client.send(JSON.stringify({ type: 'pong', ts: new Date().toISOString(), data: {} }));
    }
  }

  private broadcast(evt: BridgeEvent): void {
    const payload = JSON.stringify(evt);
    for (const [client, state] of this.clients) {
      if (client.readyState !== WebSocket.OPEN) continue;
      if (state.topics.length && !state.topics.includes('*') && !state.topics.some((t) => evt.type === t || evt.type.startsWith(t + '.') || (t === 'kitchen' && evt.type.startsWith('kitchen.')))) continue;
      if (state.station && evt.type.startsWith('kitchen.')) {
        const order = (evt.data as any)?.order;
        if (order && Array.isArray(order.stations) && !order.stations.includes(state.station)) continue;
      }
      client.send(payload);
    }
  }
}
