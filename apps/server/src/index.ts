import { createApp } from './app.js';
import { createEtaEngine, EtaMonitor } from './eta-monitor.js';
import { SessionMonitor } from '@codex-monitor/codex-reader';
import { AgentStatusReader } from './agent-status.js';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { LiveStatusReader } from './live-status.js';
import { SessionTitleReader } from './session-titles.js';

const value = process.env.SERVER_PORT ?? '4317';
if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535) {
  throw new Error('SERVER_PORT deve ser um inteiro de 1 a 65535.');
}

const port = Number(value);
const reader = new SessionMonitor();
const monitor = new EtaMonitor(
  reader,
  createEtaEngine(),
  new AgentStatusReader(),
  new SessionTitleReader(),
  new LiveStatusReader(),
);
const webOrigin = process.env.CODEX_MONITOR_WEB_ORIGIN;
const assetsDirectory = fileURLToPath(
  new URL('../../web/dist/', import.meta.url),
);
const server = createApp(monitor, {
  ...(webOrigin ? { webOrigin } : {}),
  ...(existsSync(assetsDirectory) ? { assetsDirectory } : {}),
});
void reader.start();

// Bind exclusively to loopback: never expose the local API on the LAN.
server.listen(port, '127.0.0.1', () => {
  console.info(`Codex Monitor API: http://127.0.0.1:${port}/api/health`);
});
server.on('error', (error: NodeJS.ErrnoException) => {
  console.error(`Não foi possível iniciar a API (${error.code ?? 'erro'}).`);
  monitor.stop();
  void reader.stop();
  process.exitCode = 1;
});

/** Close owned connections on interruption without touching Codex processes. */
function shutdown() {
  monitor.stop();
  void reader.stop();
  server.close();
  server.closeAllConnections();
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
