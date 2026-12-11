# Codex Reader

Leitor incremental de registros JSONL do Codex, com descoberta recursiva,
observação nativa, reconciliação periódica e classificação conservadora.

`SessionMonitor` oferece `start`, `stop`, `refresh`, `snapshot`, `detail`
e `subscribe`. A raiz é configurada no construtor ou ambiente do processo.
Não há endpoint para alterar essa autorização.

Os originais são abertos somente com `O_RDONLY | O_NOFOLLOW`.
Nenhum histórico bruto, argumento de ferramenta ou resposta completa é
retido. Somente o resumo da última tarefa e evidências limitadas ficam
em memória. A saída não expõe o `cwd` original.

O pacote compila com TypeScript para `dist`; o desenvolvimento na raiz
compila primeiro e mantém um watcher. O backend usa a saída compilada,
assim como seu build final. Testes usam fontes e dados sintéticos temporários.

Detalhes de opções, limites e estados estão nos comentários públicos de
`src/index.ts`, em `src/parser.ts` e em [configuration.md](../../docs/configuration.md).
