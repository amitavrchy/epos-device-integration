import type { BridgeConfig } from '../devices/device.types.js';

/**
 * Default configuration: every device type is present as a virtual (simulated) device so the
 * whole bridge can be exercised without hardware. Real devices are added through
 * PUT /api/config or POST /api/devices.
 */
export const defaultConfig: BridgeConfig = {
  version: 1,
  reconnect: { enabled: true, initialDelayMs: 500, maxDelayMs: 15000, maxAttempts: 0 },
  devices: [
    {
      id: 'scanner-1', name: 'Virtual barcode scanner', type: 'scanner', driver: 'hid-keyboard-wedge', enabled: true,
      connection: { kind: 'virtual' },
      settings: { maxInterKeyMs: 35, minLength: 3, suffix: 'Enter', embeddedRules: 'default' },
    },
    {
      id: 'receipt-1', name: 'Virtual 80mm receipt printer', type: 'receipt-printer', driver: 'escpos-pos80', enabled: true,
      connection: { kind: 'virtual' },
      settings: { charsPerLine: 48, codePage: 'cp437', cut: true },
    },
    {
      id: 'kitchen-printer-1', name: 'Virtual kitchen impact printer', type: 'kitchen-printer', driver: 'bixolon-srp275', enabled: true,
      connection: { kind: 'virtual' },
      settings: { charsPerLine: 40, stations: ['kitchen'], categories: [], beep: true },
    },
    {
      id: 'label-1', name: 'Virtual label printer', type: 'label-printer', driver: 'bixolon-slcs', enabled: true,
      connection: { kind: 'virtual' },
      settings: { dpi: 203, labelWidthMm: 50, labelHeightMm: 30, gapMm: 3 },
    },
    {
      id: 'drawer-1', name: 'Virtual cash drawer (via receipt printer)', type: 'cash-drawer', driver: 'escpos-drawer-kick', enabled: true,
      connection: { kind: 'printer-attached', printerId: 'receipt-1' },
      settings: { pin: 2, onTimeMs: 50, offTimeMs: 500 },
    },
    {
      id: 'scale-1', name: 'Virtual weighing scale', type: 'scale', driver: 'nci-scp01', enabled: true,
      connection: { kind: 'virtual' },
      settings: { protocol: 'nci-scp01', unit: 'kg', stableReads: 2 },
    },
    {
      id: 'pole-1', name: 'Virtual pole display', type: 'pole-display', driver: 'cd5220', enabled: true,
      connection: { kind: 'virtual' },
      settings: { columns: 20, protocol: 'cd5220' },
    },
    {
      id: 'customer-screen-1', name: 'Customer facing screen', type: 'customer-display', driver: 'browser', enabled: true,
      connection: { kind: 'browser' },
      settings: { idleMessage: 'Welcome', currency: 'USD', tipPresets: [10, 15, 20] },
    },
    {
      id: 'kds-1', name: 'Kitchen display station', type: 'kitchen-display', driver: 'browser', enabled: true,
      connection: { kind: 'browser' },
      settings: { stations: ['kitchen', 'bar'], warnAfterSec: 300, lateAfterSec: 600 },
    },
    {
      id: 'terminal-1', name: 'Simulated card terminal', type: 'payment-terminal', driver: 'mock', enabled: true,
      connection: { kind: 'adapter' },
      settings: { adapter: 'mock', currency: 'USD', offlineQueue: true },
    },
  ],
};
