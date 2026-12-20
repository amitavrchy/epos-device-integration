export type DeviceType =
  | 'scanner'
  | 'receipt-printer'
  | 'kitchen-printer'
  | 'label-printer'
  | 'cash-drawer'
  | 'scale'
  | 'customer-display'
  | 'pole-display'
  | 'kitchen-display'
  | 'payment-terminal'
  | 'caller-id';

export const DEVICE_TYPES: DeviceType[] = [
  'scanner', 'receipt-printer', 'kitchen-printer', 'label-printer', 'cash-drawer',
  'scale', 'customer-display', 'pole-display', 'kitchen-display', 'payment-terminal', 'caller-id',
];

export type ConnectionKind = 'virtual' | 'tcp' | 'serial' | 'hid-keyboard' | 'camera' | 'browser' | 'printer-attached' | 'adapter';

export interface ConnectionConfig {
  kind: ConnectionKind;
  /** TCP host (network printers on port 9100, TCP scales). */
  host?: string;
  port?: number;
  /** Serial port path: COM3 on Windows, /dev/ttyUSB0 on Linux. */
  path?: string;
  baudRate?: number;
  dataBits?: 5 | 6 | 7 | 8;
  stopBits?: 1 | 1.5 | 2;
  parity?: 'none' | 'even' | 'odd' | 'mark' | 'space';
  /** For cash drawers: id of the receipt printer whose drawer-kick port drives the drawer. */
  printerId?: string;
}

export type DeviceStatus = 'connected' | 'connecting' | 'disconnected' | 'disabled' | 'error' | 'passive';

export interface DeviceConfig {
  id: string;
  name: string;
  type: DeviceType;
  /** Driver / profile name, e.g. escpos-epson, escpos-pos80, star-escpos, bixolon-srp275, bixolon-slcs. */
  driver: string;
  enabled: boolean;
  connection: ConnectionConfig;
  /** Driver specific settings (paper width, station routing, protocol, etc.). */
  settings: Record<string, unknown>;
}

export interface DeviceInfo extends DeviceConfig {
  status: DeviceStatus;
  lastError?: string;
  transport?: string;
}

export interface ReconnectConfig {
  enabled: boolean;
  initialDelayMs: number;
  maxDelayMs: number;
  maxAttempts: number;
}

export interface BridgeConfig {
  version: 1;
  reconnect: ReconnectConfig;
  devices: DeviceConfig[];
}
