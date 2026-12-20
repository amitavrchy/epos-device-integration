import { Controller, Get } from '@nestjs/common';
import { BridgeService } from './bridge.service.js';

@Controller()
export class HealthController {
  constructor(private readonly bridge: BridgeService) {}

  @Get('health')
  health() {
    const devices = this.bridge.manager.list();
    return {
      status: 'ok',
      service: 'epos-device-integration',
      uptimeSec: Math.round((Date.now() - this.bridge.startedAt.getTime()) / 1000),
      devices: devices.length,
      offline: devices.filter((d) => d.status === 'disconnected' || d.status === 'error').map((d) => d.id),
    };
  }
}
