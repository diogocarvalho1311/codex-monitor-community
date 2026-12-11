# Configuração compartilhada

`tsconfig.base.json` ativa tipagem estrita, validação de acessos indexados
e opcionais exatos. O alvo ES2023 corresponde ao Node 24 e a navegadores
modernos. `Bundler` é o padrão dos pacotes consumidos pelo Vite; o servidor
sobrescreve `module` e `moduleResolution` com `NodeNext`.

`noEmit` evita artefatos durante validação. O build do servidor o desativa,
especifica `rootDir`/`outDir` e exclui testes. React adiciona DOM e JSX
somente nos módulos de interface. O Vite cuida do build web.

Os manifests usam `private` para impedir publicação acidental no npm.
`workspace:*` liga exclusivamente os pacotes locais. `shared` exporta
somente tipos; `ui` exporta TSX para processamento pelo Vite.
O leitor exporta JavaScript e declarações compilados em `dist`; seus testes
usam TSX sobre as fontes. A raiz compila o leitor antes de desenvolver,
validar tipos ou testar. O pacote de ETA permanece sem exports funcionais.

Na raiz, `packageManager` fixa pnpm e `engines` restringe a versão de
runtime validada. `build` e `typecheck` percorrem os pacotes que possuem
esses scripts. `dev` coordena as duas aplicações e seu encerramento.
`check` reúne as verificações sem gerar build. `format` altera a
formatação; `format:check` apenas verifica. `hooks:install` configura
somente este repositório. `security:secrets` exige Gitleaks no PATH.

Prettier usa aspas simples e vírgulas finais. ESLint cobre TS/TSX e MJS,
aplica regras React apenas à interface e exclui artefatos gerados.
