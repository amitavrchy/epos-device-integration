export class DeviceError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status = 400,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'DeviceError';
  }
}

export const notFound = (what: string) => new DeviceError(what + ' not found', 'NOT_FOUND', 404);
export const offline = (what: string) => new DeviceError(what + ' is offline', 'DEVICE_OFFLINE', 503);
