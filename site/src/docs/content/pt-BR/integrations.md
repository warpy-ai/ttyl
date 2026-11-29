---
title: Apps
description: Conecte 55 apps hospedados, do Linear e do GitHub ao Notion, Sentry e Stripe, ou adicione qualquer servidor MCP seu, uma vez pra todos os perfis ou só pros que você escolher. Os logins rodam no seu navegador e as chaves ficam nas suas Chaves do macOS.
---

Os parças chegam nos apps pelo servidor MCP remoto de cada provedor. O ttyl não adiciona ferramentas próprias; ele cuida do login e entrega pra cada sessão um servidor funcionando. **Ajustes › Apps** lista eles por grupo (Código, Documentos e arquivos, Trabalho e reuniões, Design, Pesquisa, Dados, Negócios, Automação), com busca e os conectados no topo. A maioria entra pelo navegador e pronto; alguns, como Context7 e DeepWiki, nem precisam de login.

Estes sete têm configuração própria:

| Integração | Servidor MCP | Configuração do app |
| --- | --- | --- |
| Linear | `https://mcp.linear.app/mcp` | Nenhuma |
| Jira (Atlassian) | `https://mcp.atlassian.com/v1/mcp` | Nenhuma |
| GitHub | `https://api.githubcopilot.com/mcp/` | Nenhuma: o GitHub App do ttyl |
| Slack | `https://mcp.slack.com/mcp` | O seu app do Slack, uma vez |
| Gmail | `https://gmailmcp.googleapis.com/mcp/v1` | O seu cliente OAuth do Google, uma vez |
| Google Drive | `https://drivemcp.googleapis.com/mcp/v1` | O mesmo cliente do Google |
| Outlook | Servido pelo ttyl via Microsoft Graph | Nenhuma: o app Microsoft do ttyl |

## Conecte {#connect}

**Apps…** no menu da barra de menus, ou **Ajustes › Apps**. Clique em **Conectar** num app, escolha quem pode usar, depois **Conectar** de novo: o navegador abre, você entra no provedor, e o app vira **Conectado** sozinho.

**Quem pode usar** é **Todos os perfis** por padrão, incluindo perfis que você adicionar depois. Escolha **Só alguns perfis** pra manter, digamos, o Slack do trabalho longe de um perfil pessoal. Dá pra mudar depois sem entrar de novo. Um perfil que fez login por conta própria mantém o próprio login.

```sh
ttyl integrations --profile '*'                     # apps compartilhados por todos os perfis
ttyl integrations                                   # status no perfil padrão
ttyl integrations connect linear --profile work     # abre o navegador
ttyl integrations disconnect linear --profile work
```

## GitHub {#github}

O GitHub funciona como o Claude GitHub App: não tem nada pra registrar. Clique em **Conectar** no GitHub e o ttyl mostra um código curto. Clique em **Copiar o código e abrir o GitHub**, cole na página "Authorize your device" do GitHub e diga sim. Na primeira vez, o ttyl então abre a página onde você instala o GitHub App do ttyl na sua conta ou nas suas organizações e escolhe os repositórios em que os parças podem trabalhar. Mude isso quando quiser em **Escolher contas e repositórios**, no GitHub.

Um login do GitHub serve todos os perfis e a lista de repositórios do formulário de workspace novo. Nenhum client secret é guardado nem distribuído.

## Adicione um app seu {#add-an-app-of-your-own}

Qualquer servidor MCP que não está na lista funciona também. Clique em **+ Adicionar app personalizado** ao lado da busca, depois escolha como adicionar:

- **Endereço do servidor**: a URL de um servidor remoto (`https`, ou `http` neste Mac). Em **Login**, deixe **Descobrir** e o ttyl pergunta pro servidor se ele quer login pelo navegador, ou escolha **No navegador**, **Chave de API** (um header como `Authorization: Bearer …`) ou **Nenhum**.
- **Comando**: um servidor que roda neste Mac, como `npx -y @acme/mcp-server`. Marque a caixa pra adicionar as variáveis de ambiente que ele precisa, como uma chave de API.
- **Colar configuração**: cole o que a documentação do app mostra e o ttyl preenche o formulário. Ele lê um bloco `mcpServers` (Claude, Cursor), o `servers` do VS Code, o `context_servers` do Zed ou uma linha `claude mcp add`. Placeholders como `<YOUR_API_KEY>` ficam vazios pra você preencher.

Escolha quem pode usar, como em qualquer app, e clique em **Adicionar**. Os seus apps ficam em **Adicionados por você** no topo da lista; **Remover** esquece o app e as chaves dele.

As chaves que você cola vão pras Chaves do macOS, nunca pra um arquivo. Um servidor remoto recebe os headers do ttyl a cada início, e um comando com chaves é iniciado pelo ttyl, que entrega o ambiente pra ele. Só adicione servidores em que você confia: um parça pode chamar qualquer ferramenta que eles oferecem, depois que você aprova.

## Outlook {#outlook}

O Outlook cobre e-mail e agenda de contas Microsoft de trabalho, escola e pessoais (outlook.com, Hotmail). O servidor do Outlook hospedado pela Microsoft exige licença do Microsoft 365 Copilot, então o ttyl roda um servidor do Outlook pequeno por conta própria, via Microsoft Graph, conectado com a sua conta Microsoft. Os parças podem buscar e ler e-mails, escrever rascunhos, listar eventos e criar eventos. Eles nunca enviam e-mail: os rascunhos ficam na pasta Rascunhos do seu Outlook pra você enviar.

Pra usar um app Microsoft seu, registre um no Microsoft Entra para **qualquer organização e contas Microsoft pessoais**, adicione a plataforma **Mobile and desktop applications** com o redirect URL `http://localhost:47615/callback`, ative **Allow public client flows** e cole o **Application (client) ID**. Não precisa de secret.

## Slack, Gmail e Drive {#slack-gmail-and-drive}

Slack, Gmail e Drive não têm registro dinâmico de cliente, então o ttyl traz os próprios apps OAuth pra eles: um cliente do Google pro Gmail e o Drive, e um app do Slack. Eles conectam com um clique, como os outros.

### Usando o seu próprio app {#using-your-own-app}

Você ainda pode usar um app OAuth seu, por exemplo quando o seu Google Workspace só libera apps aprovados, ou numa build sem os apps do ttyl (onde essas linhas mostram **Precisa configurar o app uma vez**). Um app que você salva vale mais que o do ttyl. **Configurar…** te guia: um link pro console do provedor, a URL de redirecionamento, e campos pro client ID e o secret.

Registre o app com esta URL de redirecionamento:

```text
http://localhost:47615/callback
```

No Google, crie um cliente OAuth do tipo **Desktop app** e ligue as APIs do Gmail e do Drive. Um cliente do Google serve os dois.

No Slack, adicione estes **user token scopes** em OAuth & Permissions:

```text
canvases:read canvases:write channels:history channels:read chat:write emoji:read
files:read files:write groups:history groups:read im:history im:read mpim:history
mpim:read reactions:read reactions:write search:read.files search:read.im
search:read.mpim search:read.private search:read.public search:read.users
users:read users:read.email
```

```sh
TTYL_CLIENT_SECRET=... ttyl integrations app slack --client-id 123.456
```

O secret é lido do `TTYL_CLIENT_SECRET` ou do stdin, nunca de uma flag.

## Como funciona {#how-it-works}

- **Por perfil.** O Slack de um perfil de trabalho nunca chega num perfil pessoal. Copiar um perfil não copia login nenhum.
- **O login** usa OAuth com PKCE (S256). O listener de loopback na porta 47615 só existe durante o login, dez minutos no máximo.
- **Os tokens** vão pras Chaves do macOS (serviço `ai.warpy.ttyl`), nunca pra pasta de um perfil, o histórico git dela ou as cópias dela.
- **As sessões** recebem o servidor com um helper de header que pede ao ttyld rodando um token novo, renovando ele quando falta menos de dois minutos pra expirar. O armazenamento de credenciais do próprio Claude Code nunca é usado.
- **Expiração**: quando um provedor recusa renovar, a integração vira `Entre de novo` e você recebe uma notificação.
- **Aprovações**: as ferramentas das integrações passam pelo cartão de aprovação normal. Mandar, postar e mudar coisas sempre precisam de um sim.

Integrações conectadas depois chegam nos parças iniciados depois disso.
