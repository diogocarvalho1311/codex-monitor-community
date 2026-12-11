import { spawn } from 'node:child_process';

// Reuse the exact pnpm binary running this script, without shell interpolation.
const pnpm = process.env.npm_execpath;
if (!pnpm) throw new Error('Inicie com pnpm dev.');
const children = ['codex-reader', 'eta-engine', 'server', 'web'].map((name) =>
  spawn(process.execPath, [pnpm, '--filter', `@codex-monitor/${name}`, 'dev'], {
    stdio: 'inherit',
    detached: process.platform !== 'win32',
  }),
);
let stopping = false;

/** Terminate all owned process groups, including their watcher processes. */
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) {
    if (!child.pid) continue;
    try {
      if (process.platform === 'win32') child.kill('SIGTERM');
      else process.kill(-child.pid, 'SIGTERM');
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  }
  const timeout = setTimeout(() => {
    for (const child of children) {
      if (!child.pid) continue;
      try {
        if (process.platform === 'win32') child.kill('SIGKILL');
        else process.kill(-child.pid, 'SIGKILL');
      } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
    }
  }, 3000);
  timeout.unref();
}

for (const child of children) {
  child.once('error', () => stop(1));
  child.once('exit', (code) => stop(code ?? 1));
}
process.once('SIGINT', () => stop());
process.once('SIGTERM', () => stop());
