import assert from 'node:assert/strict';
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { SessionTitleReader } from './session-titles.js';

test('chat names require exact IDs, complete bounded records and newer metadata; originals stay unchanged', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'synthetic-titles-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'index.jsonl');
  const record = (name: string, updated = '2026-01-01T00:00:00Z') =>
    JSON.stringify({
      id: 'synthetic-id',
      thread_name: name,
      updated_at: updated,
    });
  writeFileSync(
    path,
    `${record('Revisão sintética')}\n{malformed}\n${'x'.repeat(17000)}\n`,
  );
  const reader = new SessionTitleReader(path);
  const before = readFileSync(path);
  reader.refresh();
  assert.equal(reader.read('synthetic-id'), 'Revisão sintética');
  assert.equal(reader.read('other-id'), undefined);
  assert.deepEqual(readFileSync(path), before);
  appendFileSync(path, record('Novo título', '2026-02-01T00:00:00Z'));
  reader.refresh();
  assert.equal(reader.read('synthetic-id'), 'Revisão sintética');
  appendFileSync(path, `\n${record('Título antigo')}\n`);
  reader.refresh();
  assert.equal(reader.read('synthetic-id'), 'Novo título');
  renameSync(path, `${path}.old`);
  const privatePath = ['', 'home', 'synthetic-person', 'project'].join('/');
  writeFileSync(
    path,
    `${record(`Review ${privatePath} password=synthetic-secret`)}\n`,
  );
  reader.refresh();
  assert(!reader.read('synthetic-id')!.includes('/home/'));
  assert(!reader.read('synthetic-id')!.includes('synthetic-secret'));
  rmSync(path);
  symlinkSync(`${path}.old`, path);
  reader.refresh();
  assert.equal(reader.read('synthetic-id'), undefined);
});
