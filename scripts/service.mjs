/** Explicit opt-in per-user startup configuration; never runs during dependency installation. */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { startupConfiguration } from './service-config.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const label = 'org.codex-monitor.collector';
const action = process.argv[2];
if (!['install', 'remove'].includes(action))
  throw new Error('Use pnpm service:install ou pnpm service:remove.');
if (!['darwin', 'win32'].includes(process.platform))
  throw new Error(
    'Inicialização automática disponível para macOS e Windows. Use pnpm start no Linux.',
  );
const path =
  process.platform === 'darwin'
    ? join(homedir(), 'Library', 'LaunchAgents', `${label}.plist`)
    : join(
        process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'),
        'Microsoft',
        'Windows',
        'Start Menu',
        'Programs',
        'Startup',
        'CodexMonitor.cmd',
      );
const marker = 'CodexMonitor managed user startup';
if (existsSync(path) && !readFileSync(path, 'utf8').includes(marker))
  throw new Error(
    'Arquivo de inicialização não reconhecido; não será substituído.',
  );
if (action === 'remove') {
  if (process.platform === 'darwin') {
    try {
      execFileSync(
        'launchctl',
        ['bootout', `gui/${process.getuid()}/${label}`],
        { stdio: 'ignore' },
      );
    } catch {
      /* Already unloaded is harmless. */
    }
  }
  if (existsSync(path)) unlinkSync(path);
  console.info(
    'Inicialização automática removida. No Windows, o processo atual termina ao sair da conta ou encerrar sua janela.',
  );
} else {
  if (
    !existsSync(join(root, 'apps', 'server', 'dist', 'index.js')) ||
    !existsSync(join(root, 'apps', 'web', 'dist', 'index.html'))
  )
    throw new Error('Execute pnpm build primeiro.');
  const content = startupConfiguration(
    process.platform,
    process.execPath,
    root,
  );
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, content, { mode: 0o600 });
  if (process.platform === 'darwin') {
    try {
      execFileSync(
        'launchctl',
        ['bootout', `gui/${process.getuid()}/${label}`],
        { stdio: 'ignore' },
      );
    } catch {
      /* First installation has no loaded service. */
    }
    execFileSync('launchctl', ['bootstrap', `gui/${process.getuid()}`, path], {
      stdio: 'inherit',
    });
  }
  console.info(
    'Inicialização automática instalada para este usuário. No Windows, ela começa no próximo login; use pnpm start agora.',
  );
}
