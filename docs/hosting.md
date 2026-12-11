# Hospedagem e domínio próprio

O uso local não precisa de hospedagem. O servidor do computador já entrega
interface e API em uma única origem local.

## Interface pública estática

```sh
pnpm build:cloudflare
```

Publique somente `apps/web/dist-cloudflare` em um Worker de assets estáticos. O build
`cloudflare` usa o coletor do computador onde o navegador está aberto, após o
clique explícito em conectar. Configure no coletor a origem HTTPS exata em
`CODEX_MONITOR_WEB_ORIGIN` e permita o acesso local solicitado pelo navegador.

Uma interface estática pública não recebe os registros de cada instalação.
Ela sozinha não conecta o celular aos chats de outro computador. Não publique
o diretório inteiro do projeto, `.env`, bancos ou arquivos de autenticação.

## Domínio próprio

Você precisa registrar um domínio disponível e ter controle do DNS. O registro
pode ter custo e renovações. Configure um Custom Domain no Worker estático e
atualize `CODEX_MONITOR_WEB_ORIGIN` para a nova origem exata. Mantenha os cabeçalhos
CSP, `no-referrer` e proteção contra enquadramento de `apps/web/public/_headers`.

Não use o domínio de outra pessoa e não trate uma consulta RDAP sem registro
como garantia de disponibilidade ou preço. Confirme isso no registrador antes
de contratar. O código não depende de um domínio específico nem de uma conta
Cloudflare do autor.

## URL móvel fixa

`pnpm mobile` é temporário e imprime uma URL `trycloudflare.com` a cada execução.
Quick Tunnels são indicados para testes e uso ocasional. Não compartilhe uma
URL do coletor 4317 através de um túnel desprotegido.

Para uma URL estável, use um Cloudflare Tunnel gerenciado e uma aplicação
Cloudflare Access com política restrita aos e-mails autorizados, ou uma VPN
privada equivalente. Essa implantação exige configurar e verificar a identidade
no seu ambiente. O comando temporário não cria recursos permanentes, políticas,
contas nem registros DNS. Não há um serviço central onde os usuários enviam chats.

Fontes oficiais:

- [Quick Tunnels e limitações](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/).
- [Instalação do conector](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/).
- [Cloudflare Tunnel](https://developers.cloudflare.com/tunnel/).
- [Workers Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/).
