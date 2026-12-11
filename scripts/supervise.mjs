/** Restart only this installation's compiled collector, at most once every 30 seconds. */
import { spawn } from 'node:child_process';
import { clearTimeout } from 'node:timers';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
let stopping = false;
let timer;
let child;
/** Launch without shell interpolation or inherited session credentials. */
function start() {
  child = spawn(
    process.execPath,
    [
      '--env-file-if-exists=.env',
      fileURLToPath(new URL('../apps/server/dist/index.js', import.meta.url)),
    ],
    { cwd: root, stdio: 'ignore' },
  );
  child.once('error', retry);
  child.once('exit', retry);
}
/** A shared guard prevents an error and exit from scheduling two collectors. */
function retry() {
  if (!stopping && !timer)
    timer = setTimeout(() => {
      timer = undefined;
      start();
    }, 30000);
}
/** Stop the owned child without changing Codex or other installations. */
function stop() {
  stopping = true;
  clearTimeout(timer);
  child?.kill('SIGTERM');
}
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
start();
