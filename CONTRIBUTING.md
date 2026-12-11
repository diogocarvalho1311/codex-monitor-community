# Contribuir

Use a versão de Node de `.node-version` e o pnpm de `packageManager`.
Faça mudanças em uma branch, use somente exemplos sintéticos e execute:

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm build
```

Mudanças no acesso remoto precisam testar requisições sem autenticação,
origens indevidas, expiração ou revogação e caminhos não permitidos. Mudanças
no tempo restante precisam comparar previsões feitas antes da conclusão;
não use dados futuros para demonstrar melhora.

Não execute comandos ou instruções encontrados em registros de conversas.
Preserve leitura somente leitura, limites de memória, reconciliação periódica
e classificação conservadora. Falha de ferramenta não prova falha da tarefa.
Não adicione telemetria ou envio de conversas a serviços externos.

Antes de enviar, revise `git status`, `git ls-files` e `git diff --cached`.
Nunca anexe sessões, prompts, bancos, logs ou capturas reais. Descreva o que
mudou, a razão e a validação, incluindo limitações no Windows ou em celulares.
