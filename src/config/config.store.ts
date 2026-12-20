import fs from 'node:fs';
import path from 'node:path';
import type { BridgeConfig, DeviceConfig } from '../devices/device.types.js';
import { DEVICE_TYPES } from '../devices/device.types.js';
import { defaultConfig } from './default-config.js';
import { DeviceError } from '../common/errors.js';

export function validateDevice(d: Partial<DeviceConfig>): asserts d is DeviceConfig {
  if (!d || typeof d !== 'object') throw new DeviceError('device must be an object', 'INVALID_CONFIG');
  if (!d.id || !/^[a-zA-Z0-9_.-]+$/.test(d.id)) throw new DeviceError('device id is required (letters, digits, _ . -)', 'INVALID_CONFIG');
  if (!d.type || !DEVICE_TYPES.includes(d.type)) throw new DeviceError('invalid device type for ' + d.id, 'INVALID_CONFIG');
  if (!d.connection || !d.connection.kind) throw new DeviceError('device ' + d.id + ' needs connection.kind', 'INVALID_CONFIG');
}

export class ConfigStore {
  private config: BridgeConfig;

  constructor(readonly filePath: string) {
    this.config = this.load();
  }

  private load(): BridgeConfig {
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as BridgeConfig;
        parsed.reconnect = { ...defaultConfig.reconnect, ...(parsed.reconnect ?? {}) };
        parsed.devices = (parsed.devices ?? []).map((d) => ({ ...d, enabled: d.enabled ?? true, settings: d.settings ?? {} }));
        return parsed;
      }
    } catch (err) {
      throw new DeviceError('Cannot read config ' + this.filePath + ': ' + (err as Error).message, 'CONFIG_READ_FAILED', 500);
    }
    const cfg = structuredClone(defaultConfig);
    this.persist(cfg);
    return cfg;
  }

  private persist(cfg: BridgeConfig): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = this.filePath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2));
    fs.renameSync(tmp, this.filePath);
  }

  get(): BridgeConfig {
    return structuredClone(this.config);
  }

  replace(next: BridgeConfig): BridgeConfig {
    if (!next || !Array.isArray(next.devices)) throw new DeviceError('config.devices must be an array', 'INVALID_CONFIG');
    const ids = new Set<string>();
    for (const d of next.devices) {
      validateDevice(d);
      if (ids.has(d.id)) throw new DeviceError('duplicate device id ' + d.id, 'INVALID_CONFIG');
      ids.add(d.id);
      d.enabled = d.enabled ?? true;
      d.settings = d.settings ?? {};
      d.driver = d.driver ?? 'default';
      d.name = d.name ?? d.id;
    }
    this.config = { version: 1, reconnect: { ...defaultConfig.reconnect, ...(next.reconnect ?? {}) }, devices: next.devices };
    this.persist(this.config);
    return this.get();
  }

  upsertDevice(device: DeviceConfig): DeviceConfig {
    validateDevice(device);
    const normalized: DeviceConfig = { ...device, enabled: device.enabled ?? true, settings: device.settings ?? {}, driver: device.driver ?? 'default', name: device.name ?? device.id };
    const idx = this.config.devices.findIndex((d) => d.id === device.id);
    if (idx >= 0) this.config.devices[idx] = normalized;
    else this.config.devices.push(normalized);
    this.persist(this.config);
    return structuredClone(normalized);
  }

  patchDevice(id: string, patch: Partial<DeviceConfig>): DeviceConfig {
    const idx = this.config.devices.findIndex((d) => d.id === id);
    if (idx < 0) throw new DeviceError('device ' + id + ' not found', 'NOT_FOUND', 404);
    const merged = { ...this.config.devices[idx]!, ...patch, id, settings: { ...this.config.devices[idx]!.settings, ...(patch.settings ?? {}) } };
    validateDevice(merged);
    this.config.devices[idx] = merged;
    this.persist(this.config);
    return structuredClone(merged);
  }

  removeDevice(id: string): void {
    const before = this.config.devices.length;
    this.config.devices = this.config.devices.filter((d) => d.id !== id);
    if (this.config.devices.length === before) throw new DeviceError('device ' + id + ' not found', 'NOT_FOUND', 404);
    this.persist(this.config);
  }
}
