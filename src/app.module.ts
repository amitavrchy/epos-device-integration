import { Module, type ArgumentsHost, Catch, type ExceptionFilter, HttpException } from '@nestjs/common';
import type { Response } from 'express';
import { BridgeService } from './bridge.service.js';
import { ApiController } from './api.controller.js';
import { HealthController } from './health.controller.js';
import { EventsGateway } from './events/events.gateway.js';
import { DeviceError } from './common/errors.js';
import { PaymentTerminalError } from './payments/payment-adapter.js';

@Catch()
export class ApiErrorFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    if (exception instanceof DeviceError) {
      res.status(exception.status).json({ error: exception.code, message: exception.message, details: exception.details });
      return;
    }
    if (exception instanceof PaymentTerminalError) {
      res.status(exception.code === 'OFFLINE' || exception.code === 'NOT_CONNECTED' ? 503 : 502).json({ error: 'PAYMENT_' + exception.code, message: exception.message });
      return;
    }
    if (exception instanceof HttpException) {
      res.status(exception.getStatus()).json(exception.getResponse());
      return;
    }
    const message = exception instanceof Error ? exception.message : String(exception);
    res.status(500).json({ error: 'INTERNAL_ERROR', message });
  }
}

@Module({
  controllers: [ApiController, HealthController],
  providers: [BridgeService, EventsGateway],
})
export class AppModule {}
