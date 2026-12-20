# epos-device-integration

Local device service (bridge) that runs on the till machine and connects POS hardware to the Epos clone.
Node.js + TypeScript + NestJS. It exposes a local HTTP API and a WebSocket stream (`/ws`) that the till frontend,
kitchen display, customer display and backend can call.

By default it binds to `127.0.0.1:4100`. Every device type has a **virtual (simulated) device** in the default
configuration, so all integrations can be exercised without hardware.

## Epos repositories

This project is split into separate repositories (no monorepo). They talk to each other over HTTP/WebSocket APIs only.

| Repository | Purpose | Default port |
| --- | --- | --- |
| epos-pos-frontend | Cashier till app for touch terminals, plus customer-facing screen at /customer-display | 5173 |
| epos-backoffice-frontend | Back office web app: products, inventory, staff, reports, devices, settings | 5174 |
| epos-backend | Main API (NestJS + PostgreSQL) | 4000 |
| epos-kitchen-display | Kitchen display screen for hospitality orders | 5175 |
| epos-online-ordering | Customer-facing online ordering for collection and delivery (Next.js) | 3000 |
| epos-device-integration | Local device bridge on the till machine (this repository) | 4100 |

## Run

```bash
npm install
cp .env.example .env
npm run start:dev        # or: npm run build && npm start
npm test                 # unit + API tests
npm run simulate         # optional TCP printer simulator on 127.0.0.1:9100
```

Configuration lives in `DATA_DIR/devices.json` (created from the defaults on first start) and can be changed at runtime through the API.

## Architecture

- `devices/` - device registry, runtime state, orchestration of all device operations.
- `transport/` - `TcpTransport` (network devices), `SerialTransport` (RS-232 / USB virtual COM via `serialport`), `MemoryTransport` (virtual devices), `ReconnectingConnection` (exponential backoff reconnect).
- `scanners/`, `printers/`, `labels/`, `drawer`, `scales/`, `display/`, `kitchen/`, `payments/` - protocol code per device type with TypeScript interfaces.
- `simulators/` - virtual printer, scale, pole display and a TCP printer simulator.
- `events/` - event bus and WebSocket gateway.
- `config/` - peripherals settings model and JSON config store.
- Structured JSON logging (`LOG_LEVEL`).

## Device integrations

### 1. Barcode scanners
- USB HID keyboard-wedge and wireless (Bluetooth/2.4 GHz HID) scanners: captured by the till browser; `POST /api/scanners/keystrokes` classifies a keystroke trace as `scanner` or `keyboard` by inter-key timing (burst + Enter/Tab terminator). The same algorithm runs in epos-pos-frontend.
- Serial / USB-COM scanners: configure `connection.kind = "serial"`; lines ending in CR/LF/Tab become scan events.
- 2D scanners (QR, Data Matrix, PDF417): payloads are passed through, QR detected, GS1 element strings (`]C1`, `]d2`, `]Q3`) parsed into AIs.
- Parsing: symbology detection, GS1 mod-10 check digit validation, symbology identifier stripping, **price/weight embedded EAN-13** (prefixes 02, 20-29; default layout PP IIIII VVVVV C, configurable with `settings.embeddedRulesList`).
- Camera scanning on mobile devices: implemented in epos-pos-frontend with the browser `BarcodeDetector` API where supported; results are posted to the bridge.

### 2. Receipt printers
- ESC/POS over network/Ethernet (raw TCP, port 9100) and serial/USB virtual COM ports.
- Dialects: `escpos-epson` (Epson TM and compatibles), `escpos-pos80` (generic POS80 / POS80Gx 80 mm), `star-escpos` (Star TSP **in ESC/POS emulation mode**; Star Line mode is not implemented), `bixolon-srp275`.
- Receipt layout: header, receipt/order/table/staff, items with modifiers and notes, subtotal, discounts, service charge, taxes, tip, total, payments and change, footer, 1D barcode, QR code, cut, optional drawer kick. Test print endpoint.
- USB printers installed as Windows printer queues (spooler) are not written directly; use a TCP connection, a virtual COM port, or a raw USB port supported by the OS.

### 3. Kitchen / impact printers
- Order tickets (new / change / void / reprint banners, table, staff, time, items, modifiers, notes), large item text, buzzer, feed instead of cut for impact printers.
- Routing to printers by station and/or product category (`settings.stations`, `settings.categories`).
- Profile `bixolon-srp275` for Bixolon SRP-275 style impact printers (40 columns, ESC/POS command set).

### 4. Label printers
- Bixolon SLP-DX220: labels are generated in **SLCS**, Bixolon's native label language, documented for the SLP-DX220/DX223/DX420/DX423 series in the *BIXOLON SLCS Programming Manual*. Uses `CB`, `SW`, `SL`, `T`, `B1` (EAN-13/UPC-A/EAN-8/Code128) and `P`.
- Optional ZPL output (`"language": "zpl"`) for printers in ZPL emulation; ZPL support on the DX220 itself was not verified.

### 5. Cash drawer
- Open through the receipt printer drawer-kick connector: `ESC p m t1 t2` (pin 2 or pin 5, configurable pulse timing).
- Direct terminal port (serial) with the same pulse or a custom byte sequence (`settings.directCommandHex`).
- Every open attempt is recorded (`GET /api/drawers/events`) with reason, staff id, method and result, and broadcast as `drawer.opened`.

### 6. Weighing scales
- `nci-scp01`: Avery Weigh-Tronix / NCI SCP-01 protocol (`W\r` request, `LF weight units CR LF status CR ETX`), including stable/motion, zero, under/over capacity. The Brecknell 6700U series manual lists SCP01 as the NCI-compatible output mode, so the Brecknell 6710U is supported when set to SCP01.
- `continuous-ascii` and `regex`: configurable parsers for other modes.
- Avery Berkel FX120: its serial protocol document was not available, so it uses the configurable parser (`avery-berkel-fx120`) and **needs verification with the device**.
- Stable-weight reading polls until consecutive stable readings agree.

### 7. Customer display
- Pole display over serial with `cd5220`, `escpos` (Epson DM-D compatible) or `plain` encoding; mirrored automatically from the customer screen state.
- Customer-facing screen: state (idle, cart, tip, payment, receipt-options, thank-you) pushed by the till and broadcast over WebSocket; customer actions (tip selection, receipt option) are sent back as `customer-display.action` events. The screen UI is the `/customer-display` route in epos-pos-frontend.

### 8. Kitchen display
- Send orders and order changes, station routing, per-station status, item done flags, bump, recall, cancel, change history; elapsed timers are computed by the KDS from timestamps.
- Optionally prints kitchen tickets when an order is sent (`printTickets: true`).

### 9. Card payment terminals
- `PaymentTerminalAdapter` interface: `connect`, `disconnect`, `sale`, `refund`, `cancel`, `status`.
- `mock` simulator adapter for development (approve, decline on amounts ending .13, timeout on .99, offline switch, cancel).
- Offline queued card payments persisted to `DATA_DIR/offline-payments.json` and synced later.
- No proprietary processor is contacted. A real processor/terminal SDK is integrated by implementing `PaymentTerminalAdapter` and registering it with `PaymentService.registerAdapter(name, factory)`; the device then selects it with `settings.adapter`.

## HTTP API

| Method | Path | Description |
| --- | --- | --- |
| GET | /health | service health and offline devices |
| GET | /api/info | service info |
| GET | /api/events?types=&since= | recent events |
| GET / PUT | /api/config | read / replace full peripheral configuration |
| GET | /api/devices?type= | list devices with status |
| GET | /api/devices/discover | serial ports + configured devices |
| GET | /api/devices/:id | one device |
| POST | /api/devices | create/replace a device |
| PATCH / DELETE | /api/devices/:id | update / remove |
| POST | /api/devices/:id/connect, /disconnect | manual connection control |
| POST | /api/scanners/scan | `{ code, source }` parse + emit scan event |
| POST | /api/scanners/parse | parse only |
| POST | /api/scanners/keystrokes | `{ keys: [{ key, t }] }` classify wedge input |
| GET | /api/scanners/events | recent scans |
| POST | /api/printers/:id/receipt | print receipt |
| POST | /api/printers/:id/test | test print |
| POST | /api/printers/:id/raw | raw bytes (`hex`, `base64` or `text`) |
| GET | /api/printers/:id/output | inspect virtual printer jobs |
| POST | /api/kitchen-printers/print | `{ ticket, printerId? }` routed kitchen ticket |
| POST | /api/kitchen-printers/:id/print | ticket to one printer |
| POST | /api/labels/:id/print | `{ labels: [...], language? }` |
| POST | /api/drawers/:id/open | `{ reason, staffId }` |
| GET | /api/drawers/events | drawer open log |
| GET | /api/scales/:id/weight?stable=true | stable weight |
| POST | /api/scales/:id/zero, /tare | scale commands |
| POST | /api/pole-displays/:id/text | `{ line1, line2 }` |
| POST | /api/pole-displays/:id/clear | clear |
| GET | /api/pole-displays/:id/state | virtual display contents |
| GET / PUT | /api/customer-display/:id | read / update customer screen state |
| POST | /api/customer-display/:id/reset | back to idle |
| POST | /api/customer-display/:id/action | customer action |
| GET | /api/kitchen/orders?station=&includeCompleted= | KDS board |
| POST | /api/kitchen/orders | send order or change (`printTickets`) |
| PATCH | /api/kitchen/orders/:id | update order |
| POST | /api/kitchen/orders/:id/status | `{ status, station? }` |
| POST | /api/kitchen/orders/:id/recall | recall |
| POST | /api/kitchen/orders/:id/items/:itemId | `{ done }` |
| DELETE | /api/kitchen/orders/:id | cancel |
| POST | /api/payments/:id/connect | connect terminal |
| GET | /api/payments/:id/status | terminal status |
| POST | /api/payments/:id/sale, /refund, /cancel | payment operations |
| GET | /api/payments/queue | offline queue |
| POST | /api/payments/:id/sync | sync offline queue |
| GET | /api/payments/transactions/:paymentId | payment result |
| POST | /api/payments/:id/simulator | mock terminal online/offline |
| POST | /api/simulators/scan | simulate a scan |
| POST | /api/simulators/scales/:id | `{ weight, stable }` set virtual scale |
| POST | /api/simulators/devices/:id/disconnect | simulate cable unplug (tests reconnect) |

### WebSocket `/ws`
Send `{ "type": "subscribe", "topics": ["scan", "kitchen", "customer-display", ...], "station": "bar" }`.
Server pushes `{ type, ts, deviceId?, data }` events: `scan`, `scale.reading`, `drawer.opened`, `printer.job`, `device.status`, `customer-display.state`, `customer-display.action`, `kitchen.order.*`, `payment.*`.

## Device configuration example

```json
{
  "id": "receipt-1",
  "name": "Front receipt printer",
  "type": "receipt-printer",
  "driver": "escpos-pos80",
  "enabled": true,
  "connection": { "kind": "tcp", "host": "192.168.1.50", "port": 9100 },
  "settings": { "charsPerLine": 48, "cut": true }
}
```

Serial example: `"connection": { "kind": "serial", "path": "COM3", "baudRate": 9600, "dataBits": 8, "parity": "none" }`.

## Verification status

| Integration | Verified against | Real hardware |
| --- | --- | --- |
| Keyboard-wedge detection, barcode parsing, embedded EAN-13 | unit tests | not tested |
| ESC/POS receipts, test print | virtual printer, TCP printer simulator on port 9100 | not tested |
| Kitchen tickets and routing | virtual printer | not tested |
| SLCS labels | virtual printer, command syntax checked against Bixolon SLCS manual | not tested |
| Cash drawer kick | virtual printer (kick command counted), event log | not tested |
| Scale NCI SCP-01 | virtual SCP-01 scale | not tested; 6710U only if set to SCP01 |
| Avery Berkel FX120 | configurable parser only | protocol not verified |
| Pole display | virtual display decoding CD5220 / ESC POS | not tested |
| Customer screen state + WebSocket | API tests | n/a (browser UI) |
| Kitchen display orders | API + WebSocket tests | n/a (browser UI) |
| Payment terminal | mock adapter | no processor SDK integrated |
| Reconnect | simulated disconnect of virtual device | not tested |

No integration has been tested on physical hardware yet.
