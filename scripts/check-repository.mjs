import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/** Read Git metadata without shell expansion or printing file contents. */
function git(args) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
}

const stagedOnly = process.argv.includes('--staged');
const files = git(
  stagedOnly
    ? ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z']
    : ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
)
  .split('\0')
  .filter(Boolean);
const ignoredTracked = git([
  'ls-files',
  '--cached',
  '--ignored',
  '--exclude-standard',
  '-z',
])
  .split('\0')
  .filter(Boolean);
const errors = ignoredTracked.map(
  (file) => `${file}: arquivo ignorado já está no índice`,
);

// These rules supplement Git ignore rules; findings never include matched values.
const sensitiveName =
  /(?:^|\/)(?:\.env(?:\..+)?|\.npmrc|auth\.json|credentials[^/]*|id_rsa[^/]*|id_ed25519[^/]*)$|\.(?:jsonl|pem|key|p12|pfx|db|sqlite3?|log)$/i;
const sensitiveDirectory =
  /(?:^|\/)(?:\.codex|\.agent-behaviors|\.codex-monitor|\.local|sessions|transcripts|conversations|prompts|diagnostics|secrets|storage|data|backups)(?:\/|$)/;
const rules = [
  ['chave privada', /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/],
  [
    'token com formato conhecido',
    /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|sk-(?:proj-)?[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{16})\b/,
  ],
  ['credencial em URL', /https?:\/\/[^\s/@]+:[^\s/@]+@/],
  ['caminho pessoal absoluto', /\/(?:Users|home)\/[A-Za-z0-9._-]+/],
];

for (const file of new Set(files)) {
  if (
    (sensitiveName.test(file) && file !== '.env.example') ||
    sensitiveDirectory.test(file)
  ) {
    errors.push(`${file}: nome reservado para dados privados`);
    continue;
  }
  const content = stagedOnly
    ? git(['show', `:${file}`])
    : readFileSync(file, 'utf8');
  for (const [label, pattern] of rules) {
    if (pattern.test(content)) errors.push(`${file}: ${label}`);
  }
}

if (errors.length) {
  console.error('Revisão de segurança reprovada (valores omitidos):');
  for (const error of errors) console.error(`- ${error}`);
  process.exitCode = 1;
} else {
  console.info(
    `Segurança: ${new Set(files).size} arquivos verificados; nenhum indício nas regras locais.`,
  );
  console.info(
    'Esta checagem não substitui revisão humana ou um scanner como Gitleaks.',
  );
}
