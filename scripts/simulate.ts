/**
 * Development helper: starts TCP simulators that behave like network devices.
 *   npm run simulate            -> ESC/POS network printer on 127.0.0.1:9100
 * Then add a device with connection { "kind": "tcp", "host": "127.0.0.1", "port": 9100 }.
 */
import { TcpPrinterSimulator, VirtualPrinter } from '../src/simulators/virtual-devices.js';

const port = Number(process.env.SIM_PRINTER_PORT ?? 9100);
const sim = new TcpPrinterSimulator();
await sim.start(port);
console.log('TCP printer simulator listening on 127.0.0.1:' + port);
let seen = 0;
setInterval(() => {
  while (seen < sim.received.length) {
    const job = sim.received[seen++]!;
    console.log('--- job ' + seen + ' (' + job.length + ' bytes) ---');
    console.log(VirtualPrinter.preview(job));
  }
}, 300);
