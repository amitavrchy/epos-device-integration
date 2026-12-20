import path from 'node:path';
import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ConfigStore } from './config/config.store.js';
import { EventBus } from './events/event-bus.js';
import { PaymentService } from './payments/payment-service.js';
import { DeviceManager } from './devices/device-manager.js';
import { KitchenOrderBoard } from './kitchen/kitchen-orders.js';
import { Logger } from './common/logger.js';

@Injectable()
export class BridgeService implements OnModuleInit, OnModuleDestroy {
  readonly dataDir = path.resolve(process.env.DATA_DIR ?? './data');
  readonly bus = new EventBus();
  readonly store: ConfigStore;
  readonly payments: PaymentService;
  readonly manager: DeviceManager;
  readonly kitchen: KitchenOrderBoard;
  readonly startedAt = new Date();
  readonly log = new Logger('bridge');

  constructor() {
    const configPath = path.resolve(process.env.DEVICE_CONFIG ?? path.join(this.dataDir, 'devices.json'));
    this.store = new ConfigStore(configPath);
    this.payments = new PaymentService(path.join(this.dataDir, 'offline-payments.json'), (t, d, id) => this.bus.publish(t, d, id));
    this.manager = new DeviceManager(this.store, this.bus, this.payments);
    this.kitchen = new KitchenOrderBoard((type, order, extra) => this.bus.publish(type, { order, ...(extra ?? {}) }));
  }

  async onModuleInit(): Promise<void> {
    await this.manager.start();
    this.log.info('device bridge started', { config: this.store.filePath, devices: this.manager.list().length });
  }

  async onModuleDestroy(): Promise<void> {
    await this.manager.stop();
  }
}
