import fs from 'node:fs';
import path from 'node:path';
import { createApp } from './app.factory.js';
import { rootLogger } from './common/logger.js';

// Load .env if present (Node >= 20.12 has process.loadEnvFile).
const envFile = path.resolve('.env');
if (fs.existsSync(envFile) && typeof (process as any).loadEnvFile === 'function') {
  try { (process as any).loadEnvFile(envFile); } catch { /* ignore */ }
}

async function bootstrap() {
  const app = await createApp();
  const port = Number(process.env.PORT ?? 4100);
  const host = process.env.HOST ?? '127.0.0.1';
  await app.listen(port, host);
  rootLogger.info('listening', { url: 'http://' + host + ':' + port, ws: 'ws://' + host + ':' + port + '/ws' });
}
bootstrap().catch((err) => {
  rootLogger.error('failed to start', { error: (err as Error).message });
  process.exit(1);
});
