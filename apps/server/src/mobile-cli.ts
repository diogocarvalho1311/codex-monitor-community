import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createMobileGateway } from './mobile.js';
import { quickTunnelOrigin } from './quick-tunnel.js';

/** Start an opt-in temporary tunnel; credentials and sessions exist only until this process stops. */
async function main() {
  const collectorOrigin = 'http://127.0.0.1:4317';
  const health = await fetch(`${collectorOrigin}/api/health`, {
    signal: AbortSignal.timeout(5000),
  });
  if (
    !health.ok ||
    ((await health.json()) as { service?: string }).service !== 'codex-monitor'
  )
    throw new Error('Inicie primeiro o coletor com pnpm start.');
  const password = randomBytes(18).toString('base64url');
  const gateway = createMobileGateway({
    assetsDirectory: fileURLToPath(new URL('../../web/dist/', import.meta.url)),
    collectorOrigin,
    password,
  });
  await new Promise<void>((resolve, reject) => {
    gateway.server.once('error', reject);
    gateway.server.listen(4318, '127.0.0.1', resolve);
  });
  const connector = spawn(
    'cloudflared',
    ['tunnel', '--url', 'http://127.0.0.1:4318', '--no-autoupdate'],
    { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
  );
  let printed = false;
  let buffer = '';
  /** Parse only the connector hostname; never forward arbitrary diagnostics or remote session content. */
  function inspect(chunk: Buffer) {
    if (printed) return;
    buffer = (buffer + chunk.toString()).slice(-8192);
    const url = quickTunnelOrigin(buffer);
    if (!url) return;
    gateway.setPublicOrigin(url);
    printed = true;
    console.info(`Abra no celular: ${url}`);
    console.info(`Senha temporária (não compartilhe): ${password}`);
    console.info(
      'Somente dispositivos com esta senha poderão acessar. Os dados passam pela Cloudflare em HTTPS.',
    );
    console.info(
      'Ctrl+C encerra o acesso e revoga todas as sessões móveis. O computador precisa ficar ligado.',
    );
  }
  connector.stdout.on('data', inspect);
  connector.stderr.on('data', inspect);
  const timeout = setTimeout(() => {
    if (!printed) {
      console.error(
        'O túnel não ficou pronto. Confira a instalação de cloudflared e a conexão de internet.',
      );
      stop();
      process.exitCode = 1;
    }
  }, 45000);
  timeout.unref();
  let stopping = false;
  /** Stop only the connector owned by this command; leave the existing collector and Codex untouched. */
  function stop() {
    if (stopping) return;
    stopping = true;
    clearTimeout(timeout);
    connector.kill('SIGTERM');
    gateway.server.close();
    gateway.server.closeAllConnections();
  }
  connector.once('error', () => {
    console.error(
      'Não foi possível iniciar cloudflared. Instale-o conforme o README.',
    );
    stop();
    process.exitCode = 1;
  });
  connector.once('exit', (code) => {
    if (!stopping) {
      console.error('O acesso móvel foi encerrado.');
      process.exitCode = code || 1;
    }
    stop();
  });
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

void main().catch(() => {
  console.error(
    'Não foi possível iniciar o acesso móvel. Confira pnpm start, a porta 4318 e o README.',
  );
  process.exitCode = 1;
});
