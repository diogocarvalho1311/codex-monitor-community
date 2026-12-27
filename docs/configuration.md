# Configuração local

Nenhuma variável é obrigatória no uso padrão. Se necessário, copie
`.env.example` para `.env` na raiz. Esse arquivo é ignorado pelo Git.
Variáveis já definidas no processo têm precedência.

| Variável                         | Finalidade                                                           |
| -------------------------------- | -------------------------------------------------------------------- |
| `CODEX_SESSIONS_DIR`             | Diretório de sessões legível no computador; não é aceito via HTTP.   |
| `CODEX_HOME`                     | Raiz do Codex; usa a subpasta `sessions` quando não há override.     |
| `SERVER_PORT`                    | Porta local de 1 a 65535; padrão 4317. O comando móvel usa 4317.     |
| `CODEX_MONITOR_ETA=0`            | Desliga o motor estatístico sem desligar o monitor.                  |
| `CODEX_MONITOR_DATA_DIR`         | Diretório privado para SQLite, fora dos originais e do repositório.  |
| `CODEX_MONITOR_AGENT_STATUS=0`   | Desliga a leitura opcional do Agent Status.                          |
| `CODEX_MONITOR_LIVE_STATUS=0`    | Desliga a confirmação opcional pelo canal local do VS Code.          |
| `CODEX_MONITOR_AGENT_STATUS_DIR` | Diretório local dos relatos opcionais.                               |
| `CODEX_MONITOR_WEB_ORIGIN`       | Origem HTTPS exata de uma interface estática hospedada, sem caminho. |

Não defina segredos em variáveis `VITE_*`, que são incorporadas na interface.
Não altere `HOST` nem exponha o coletor em `0.0.0.0`. O acesso móvel usa um
segundo servidor autenticado, também em loopback, na porta 4318.

## Onde ficam as estatísticas

- macOS: `~/Library/Application Support/Codex Monitor/eta.sqlite`.
- Windows: `%LOCALAPPDATA%\Codex Monitor\eta.sqlite`.
- Linux: `~/.local/share/codex-monitor/eta.sqlite`.

O diretório não deve ser sincronizado nem enviado ao Git. No POSIX, o arquivo é
criado com modo 0600 e o diretório com 0700. No Windows, a proteção depende das
ACLs da pasta do usuário; os bits POSIX não garantem as mesmas permissões.

## Solução de problemas

- **Não conecta:** abra `http://127.0.0.1:4317/api/health` no computador. Se não
  responder, inicie o coletor. Uma página hospedada também depende da permissão
  de acesso local do navegador; o modo local padrão não precisa dessa permissão.
- **Chats ausentes:** envie uma mensagem, confirme a pasta de registros e aguarde
  a leitura inicial. Não confunda falta de arquivo com conclusão da tarefa.
- **Chat ativo em Desconhecidas:** após dois minutos sem evidência de execução,
  o monitor tenta confirmar o mesmo turno pelo canal local da extensão. Mantenha
  o VS Code aberto. Sem uma confirmação recente, o estado continua desconhecido;
  o monitor não prolonga a execução só porque a tarefa começou no passado.
- **Monitoramento parcial:** consulte `/api/health` e os detalhes. Registros que
  excedem o limite de 16 MiB são ignorados com memória limitada; isso pode afetar
  o histórico e a estimativa. Esse aviso, sozinho, não indica falha de conexão.
- **Leitura lenta ou arquivos vazios:** use uma instalação fora de pastas
  sincronizadas. Não copie registros privados para o projeto.
- **WSL/SSH:** execute o coletor no mesmo ambiente dos registros. Acesso entre
  ambientes pode exigir uma implantação específica; não abra portas sem autenticação.
- **Porta ocupada:** existe outro coletor. Não inicie dois serviços para a mesma
  instalação; remova a inicialização antiga antes de substituí-la.
- **Celular não conecta:** confirme coletor, `cloudflared`, internet, URL atual e
  senha atual. O endereço temporário pode levar alguns segundos para responder.
  Se o navegador indicar falha de DNS, a rede pode estar bloqueando domínios
  temporários; teste outra rede ou use uma implantação privada revisada, sem
  desativar proteções nem mudar DNS global como solução automática. Uma URL
  antiga deixa de funcionar após encerrar o túnel.

## Confirmação local de execução

O observador se conecta apenas a um roteador da extensão já existente. No macOS
e Linux, verifica proprietário e permissões do socket em `CODEX_HOME/ipc`.
No Windows, usa o named pipe local da extensão; o acesso depende das ACLs do
sistema. Não inicia o Codex, não muda sua configuração e não expõe esse canal
pela API HTTP. Desative com `CODEX_MONITOR_LIVE_STATUS=0` se necessário.

São consultadas até 32 sessões conhecidas por vez. Após a leitura completa, a
confirmação exige o mesmo turno registrado, sem conclusão e com evidência
antiga. Durante a carga inicial, exige o ID da sessão descoberto nos metadados
e um turno ativo com ID e início explícitos fornecidos pela extensão. O histórico
continua incompleto e o ETA não recebe uma previsão numérica nessa fase.

O observador solicita snapshots a cada cinco segundos e exige uma confirmação
de até 15 segundos. O protocolo interno
da extensão pode mudar: versões desconhecidas e estados ambíguos são ignorados.
O motor estatístico continua exigindo seus próprios limites e metadados válidos.

As mensagens locais podem conter histórico; o processamento usa limite de
16 MiB por frame, descarta frames maiores e retém apenas IDs, revisão, estado
e horários de início e confirmação em memória. Não salva nem envia esse conteúdo
para Cloudflare, GitHub ou o banco estatístico. O estado confirmado segue para o
painel pelo mesmo acesso local ou móvel que o usuário já configurou.
