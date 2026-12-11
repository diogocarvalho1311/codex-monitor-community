# Segurança e privacidade

Este é um monitor independente em modo leitura. Nenhum software pode garantir
risco zero. Trate sessões, títulos, relatos e trechos exibidos como dados privados.

## Limites

O coletor aceita somente loopback e valida Host e Origin. Ele não autentica
outros programas locais: software ou usuários com acesso à máquina podem ler
a API local. Isso não equivale a isolamento entre usuários do mesmo computador.
A sanitização de texto reduz alguns padrões de segredos, mas não é completa.

O modo móvel é opt-in. Um gateway separado verifica origem e senha antes de
servir dados; cookies são Secure, HttpOnly, SameSite=Strict, limitados a oito
horas. As sessões existem só em memória e são revogadas quando o processo para.
Há limite de tentativas de login, corpo de login, sessões e tempo de requisição.
O gateway não oferece execução remota nem proxy genérico de URLs.

No túnel HTTPS temporário, dados transitam pela Cloudflare. Isso não é uma
conexão ponta a ponta privada do provedor. O aplicativo não mantém um banco
remoto de conversas, mas você ainda deve avaliar navegador, máquina, provedor,
extensões e quem conhece a senha. Não exponha diretamente a porta 4317.

## Antes de publicar qualquer fork

```sh
git status --short
git ls-files
git diff --cached
pnpm security:check
```

Se disponível, execute também Gitleaks com saída redigida. `.gitignore` não
remove arquivos já rastreados. Nenhum scanner substitui revisão humana.

Não versione `.env`, tokens, logs, bancos, arquivos `.jsonl`, conversas,
capturas reais, caminhos pessoais ou relatórios privados. Instale o projeto
fora de pastas sincronizadas. Dados sintéticos devem ser claramente fictícios.

## Relatar uma vulnerabilidade

Não publique segredos em uma issue. Use o recurso privado de reporte de
vulnerabilidades do GitHub, quando habilitado, ou contate o mantenedor sem
anexar dados reais. Inclua versão, comportamento e uma reprodução sintética.
Se o reporte privado não estiver disponível, peça um canal privado antes de
compartilhar os detalhes da vulnerabilidade.
