# Codex Monitor

Painel independente para acompanhar suas sessões do Codex no VS Code.
Funciona localmente em macOS e Windows, com galeria, lista, atividade detectada,
pedidos de resposta e estimativa estatística do tempo restante por tarefa.
Desenvolvido por Diogo Carvalho. Este projeto não é um produto oficial da OpenAI
ou da Microsoft.

[Instalar no computador](#comece-no-computador) ·
[Usar no celular](#acompanhar-pelo-celular)

## Prévia do painel

Capturas da interface real com projetos, atividades e tempos fictícios.
Nenhum chat ou dado privado foi usado. As telas de celular foram simuladas
no navegador; os tempos ilustram a interface e não medem a precisão do motor.

### Computador

Tela de 1440 × 1000, com sessões em execução e aguardando resposta.

![Computador com duas sessões fictícias](docs/images/desktop.png)

### Notebook

Tela de 1280 × 800, com dois cards lado a lado.

![Notebook: tempos e atividades fictícios](docs/images/notebook.png)

### Celular na vertical

Tela de 390 × 844, com cards em uma coluna e rolagem para as demais sessões.

![Celular na vertical: sessão fictícia](docs/images/mobile-portrait.png)

### Celular na horizontal

Tela de 844 × 390, com o layout compacto e dois cards lado a lado.

![Celular na horizontal: sessões fictícias](docs/images/mobile-landscape.png)

## Comece no computador

Pré-requisitos: Git, **Node.js 24.22.3** e **pnpm 10.34.9**.
Use os instaladores oficiais do [Node.js](https://nodejs.org/en/download) e
[Git](https://git-scm.com/downloads). Depois, instale a versão de pnpm do projeto:

```sh
npm install --global pnpm@10.34.9
```

Clone o repositório para uma pasta local, fora de Google Drive, OneDrive e iCloud:

```sh
git clone https://github.com/diogocarvalho1311/codex-monitor-community.git
cd codex-monitor-community
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

Abra **<http://127.0.0.1:4317>**. O painel e a API são servidos pelo mesmo
processo. Não é necessário ter uma conta Cloudflare para usar no computador.
Mantenha o terminal aberto; `Ctrl+C` encerra somente o monitor.

No Windows, use PowerShell ou Prompt de Comando. Se o PowerShell bloquear
`pnpm.ps1`, use `pnpm.cmd` nos comandos, sem desativar a política de segurança.
A distribuição inclui CI para macOS, Windows e Linux; consulte a execução da
versão que você está instalando. Testes sintéticos não substituem a validação
com seu ambiente real do VS Code.

## Como conectar os chats

1. Use o Codex normalmente no VS Code e envie uma mensagem em uma conversa.
2. Inicie `pnpm start` na máquina e no usuário onde o Codex salva os registros.
3. O monitor descobre arquivos em `~/.codex/sessions` automaticamente. No
   Windows, isso corresponde a `%USERPROFILE%\.codex\sessions`.
4. Aguarde a leitura inicial. Arquivos grandes podem levar algum tempo; os
   estados só são confirmados depois de alcançar os registros recentes.
5. Para ver todas as sessões, selecione **Todas** e limpe a busca.

Não precisa instalar hooks nem pedir que cada chat publique um status.
Chats vazios ou sem registros persistidos não podem aparecer. A existência de
um arquivo não prova que a janela do chat está aberta.

Algumas etapas passam vários minutos sem gravar eventos. Quando um turno fica
sem evidência recente, o coletor tenta confirmar esse mesmo turno pelo canal
local de uma extensão já aberta. A confirmação expira em 15 segundos sem
renovação e é descartada se o canal cair. Nenhum comando, prompt ou aprovação
é enviado ao Codex. Se o canal não existir ou não for compatível, a leitura
dos arquivos continua e o estado pode ser **Desconhecida**. Os detalhes
indicam quando a execução foi confirmada pelo canal local.

Na inicialização, os metadados de todas as sessões são descobertos antes da
releitura dos arquivos grandes. A extensão pode confirmar o turno atual durante
essa carga. O histórico continua marcado como incompleto e o tempo de espera
permanece sem número até haver dados suficientes para o motor estatístico.

Se você usa WSL, SSH ou um ambiente remoto, os registros podem estar nesse
ambiente. Execute o monitor onde os arquivos estão acessíveis. Não copie
conversas para o repositório. Veja [configuração](docs/configuration.md).

Relatos do Agent Status são opcionais e lidos localmente, quando disponíveis.
O monitor também identifica categorias de ferramentas, como revisão, pesquisa,
edição e testes; isso não exige um agente de IA adicional.

## Iniciar automaticamente

Após `pnpm build`, você pode optar por iniciar no login:

```sh
pnpm service:install
```

No macOS, cria um LaunchAgent do usuário e o inicia. No Windows, cria um
inicializador na pasta de Inicialização do usuário, que entra em ação no próximo
login, com uma janela minimizada. O supervisor tenta recuperar o processo a cada
30 segundos. A instalação não exige alterar o registro nem a política do PowerShell.

Use uma pasta estável e mantenha o Node instalado. Não mova a instalação sem
remover e instalar novamente a inicialização automática. Não execute dois
coletores na mesma porta. Se já instalou uma versão anterior como serviço,
remova aquele serviço antes de instalar outro.

```sh
pnpm service:remove
```

No Windows, remover a inicialização não encerra uma janela que já está rodando;
feche-a ou saia da conta. Estes comandos são opcionais e nunca são executados
por `pnpm install`. A inicialização automática não habilita acesso remoto.

## Acompanhar pelo celular

O computador precisa permanecer ligado, acordado e conectado à internet.
O celular não lê diretamente os arquivos do VS Code.

1. Instale `cloudflared` seguindo as
   [instruções oficiais](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/).
   No macOS com Homebrew, use `brew install cloudflared`. No Windows, use o
   instalador oficial de 64 bits e confirme que `cloudflared --version` funciona
   em um novo terminal. O monitor não baixa executáveis automaticamente.
2. Mantenha `pnpm start` ou o serviço do coletor em execução.
3. Em outro terminal, na pasta do projeto, execute:

   ```sh
   pnpm mobile
   ```

4. Abra no celular o endereço HTTPS mostrado no terminal.
5. Digite a **senha temporária** mostrada separadamente no computador.
6. Para encerrar e revogar o acesso de todos os dispositivos, pressione `Ctrl+C`
   no terminal móvel. A senha muda a cada nova execução.

A URL sozinha não dá acesso às sessões. O programa não coloca a senha na URL, em arquivos,
no Git nem em `localStorage`. Não redirecione a saída do comando para logs que
você possa compartilhar. O navegador recebe um cookie `Secure`, `HttpOnly`
e `SameSite=Strict`, com duração máxima de oito horas. A página de login limita
as tentativas. Compartilhar a senha concede acesso aos dados exibidos no painel.

Este modo usa um **Quick Tunnel temporário**. Os dados passam pela infraestrutura
da Cloudflare, que termina o HTTPS; não é criptografia ponta a ponta até o celular.
Não há armazenamento de sessões em um banco da plataforma nem telemetria no
aplicativo, mas não podemos garantir ausência de registros na infraestrutura
ou no navegador. Use somente se aceitar esse trânsito. Para requisitos mais
estritos, prefira uma VPN privada e uma implantação revisada para seu ambiente.

Quick Tunnels têm URL variável, não oferecem garantia de disponibilidade e não
suportam SSE; o painel móvel consulta snapshots a cada cinco segundos. Para uma
URL fixa e uso permanente, veja [publicação e domínios](docs/hosting.md).

## Tempo de espera e precisão

O valor se refere à **tarefa atual**, não à idade da conversa. O motor usa
histórico local comparável e desconta esperas humanas confirmadas. Com menos
de oito exemplos compatíveis, ele se abstém. Histórico importado não conta
como validação de previsões feitas durante uma execução.

Uma previsão pode errar vários minutos. Confiança baixa e faixas amplas são
mantidas quando a evidência exige isso. Não importamos o banco ou os resultados
de outra pessoa para elevar artificialmente a confiança de uma instalação nova.

Se você acrescentar um pedido durante a execução, a previsão anterior é
invalidada e o tempo restante é reavaliado. Ele pode aumentar para considerar
o trabalho atualizado. Sem histórico compatível, aparece **Sem estimativa**
com **Faltam exemplos após novo pedido**. Isso indica falta de base, não um
cálculo ainda em andamento. Os detalhes mostram quantos exemplos existem e o
mínimo de oito. A base é verificada automaticamente, mas apenas aguardar não
garante uma previsão. O início da execução e seu tempo decorrido são preservados.
Não há um acréscimo fixo de minutos por mensagem.

```sh
pnpm eta:report
pnpm eta:review
```

`eta:review` compara alternativas nos mesmos instantes realmente registrados,
com o mesmo peso por tarefa, e mostra resultados por duração. Uma melhora na
média não basta se houver regressão nas tarefas longas. Nenhuma alternativa é
promovida automaticamente. Os relatórios são locais e não incluem IDs ou textos
de conversas; **não publique seu banco estatístico**. Veja
[avaliação](docs/eta-evaluation.md).

## Privacidade

- Cada instalação lê os próprios registros em modo somente leitura.
- O acesso local fica em `127.0.0.1`; nenhuma porta é aberta na rede local.
- O modo móvel é opcional, autenticado e desligado por padrão.
- SQLite contém hashes e estatísticas, não prompts, comandos ou saídas.
- O painel exibe trechos sanitizados da última tarefa. Sanitização não garante
  remoção de todo segredo: trate o painel como informação privada.
- Não há controles para executar comandos, responder chats ou modificar o Codex.
- O repositório público não deve conter `.env`, sessões, bancos, logs, capturas
  reais ou arquivos de autenticação. Veja [segurança](SECURITY.md).

## Desenvolvimento e contribuição

```sh
pnpm dev
pnpm check
pnpm build
```

No desenvolvimento, a interface usa `http://127.0.0.1:5173` com proxy para a API.
Encerre seu coletor anterior antes de iniciar outro na porta 4317, ou configure
`SERVER_PORT`. Prefira dados sintéticos para desenvolver e enviar pull requests.
Veja [CONTRIBUTING.md](CONTRIBUTING.md).

Código sob licença [MIT](LICENSE). A fonte Inter mantém a licença OFL distribuída
em `apps/web/public/fonts/Inter-LICENSE.txt`. O ícone do projeto é um desenho
original; nomes de produtos de terceiros identificam compatibilidade.
