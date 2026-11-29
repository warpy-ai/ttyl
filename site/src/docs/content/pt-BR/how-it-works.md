---
title: Como funciona
description: O app, o daemon ttyld, um worker por parça, e os seus próprios agentes de código (Claude Code, Codex, Gemini CLI e outros) fazendo o trabalho.
---

## Arquitetura {#architecture}

O app de desktop só conversa com o `ttyld`, e só os agentes de código conversam com os provedores deles: o Claude Code pelo Agent SDK, o Codex pelo `codex app-server`, e o Gemini CLI, Cursor, OpenCode e o resto pelo Agent Client Protocol. Tudo roda no seu Mac.

```text
┌────────────────────────── seu Mac ────────────────────────────┐
│                                                               │
│  app ttyl (Tauri)          barra, janelas, voz, notificações  │
│      │  socket Unix (0600)                                    │
│      ▼                                                        │
│  ttyld (Rust, launchd)     parças, mensagens, destino, fila,  │
│      │                     aprovações, rotinas, auditoria     │
│      │  WebSocket local (127.0.0.1)                           │
│      ▼                                                        │
│  worker, um por parça      Claude Agent SDK  ─────────────────┼──▶ API da Anthropic
│      │                                                        │     (seu plano ou
│      ▼                                                        │      sua chave de API)
│  seu `claude` instalado    logado por você                    │
└───────────────────────────────────────────────────────────────┘
```

| Peça | Onde no repo | Faz |
| --- | --- | --- |
| App | `app/` (casca Tauri em `src-tauri`, interface React em `src`) | Barra de menus, a janela única (workspaces, sessões com abas de terminal, organização, barra de entrada), voz, notificações. Não guarda credencial de agente nenhuma. |
| `ttyld` | `crates/ttyld` | O daemon: registro de parças, armazenamento de mensagens, destino, aprovações, agendador, plugins, integrações, acesso pelo celular, `ttyl mcp`. |
| Worker | `channel/` | Um por parça. Roda o `query()` do Agent SDK com as ferramentas do parça, repassa aprovações, informa o status. |
| `ttyl` | `crates/ttyld/src/bin/ttyl.rs` | A [CLI](/docs/cli/). |

## Uma mensagem, de ponta a ponta {#a-message-end-to-end}

1. Você aperta [[⏎]]. O app manda `POST /v1/messages` com o texto e os destinos.
2. O ttyld resolve os destinos, guarda a mensagem e põe na fila se o parça estiver ocupado.
3. O worker do parça entrega ela pra sessão do agente (Claude Code, Codex, Gemini CLI…) como um turno.
4. Chamadas de ferramenta que precisam de permissão voltam como aprovações; o app mostra um cartão.
5. O parça responde com a ferramenta `reply` (ou o texto final do turno), atualiza o status enquanto trabalha, e o ttyld transmite tudo pro app.

## Ferramentas do parça {#mate-tools}

Além das ferramentas do próprio Claude Code, cada parça ganha as do ttyl:

| Ferramenta | Faz |
| --- | --- |
| `reply`, `send_file` | Responde na janela; manda um arquivo como ficha. |
| `set_status` | A linha de status e a nota, com um emoji de selo opcional. |
| `notify` | Um aviso urgente no meio da tarefa. Com limite de frequência. |
| `pass` | Viu uma mensagem de grupo, nada a acrescentar. |
| `suggest_name` | A ficha única de "me chama de …?". |
| `start_helper`, `message_helper`, `close_helper` | [Ajudantes](/docs/helpers/). |
| `handoff`, `request_merge` | O [time de código](/docs/coding-team/). |
| `start_branch` | Uma branch em todos os repositórios em que o parça tem worktree. |
| `show_box`, `read_box` | Abre a sessão de um parça na janela; lê a conversa de outro parça. |

## Motores {#engines}

Todo parça roda sem interface pelo worker do Agent SDK por padrão, então não tem terminal, tmux nem diálogo de canal. O [modo](/docs/profiles/#plan-or-api-key) de um perfil só decide como esse worker faz login.

| Motor | Como | Quando |
| --- | --- | --- |
| `sdk` (padrão) | Worker do Agent SDK usando o seu `claude` | Sempre, a não ser que você escolha outro. |
| `tmux` | Um `claude` interativo por parça no tmux, pelo `ttyl-channel` | Opcional, com `ttyld --engine tmux`. Cada parça novo pergunta uma vez, no terminal dele, se pode carregar o canal de desenvolvimento. |
| `manual` | Nada começa sozinho | Pra desenvolver a encanação. |

## O servidor de sessões {#the-session-server}

O `ttyld` é um servidor de sessões: ele é dono de todo parça, e todo o resto é um cliente que se conecta e se desconecta. Fechar o app, fechar uma janela ou o celular perder sinal nunca para um parça.

| Cliente | Chega no ttyld por |
| --- | --- |
| O app do desktop | O socket Unix |
| A CLI `ttyl` e o `ttyl mcp` | O socket Unix |
| Um iPhone pareado | Tailscale, porta 37130, com um token próprio do aparelho ([Celular](/docs/phone/)) |

- **Reconectar.** Todo evento em `/v1/stream` tem um número, e o ttyld guarda os últimos 4.096. Um cliente que cai (um celular num túnel, um Mac acordando) se reconecta e recebe só o que perdeu; depois que o ttyld reinicia, ele recebe um retrato novo.
- **Reinícios.** Quando o ttyld reinicia, cada parça retoma a sessão do agente de onde parou.
- **Ficar acordado.** Enquanto algum parça está rodando, o ttyld não deixa o Mac dormir por inatividade, e libera dois minutos depois que o último para.

Vem aí, pela [spec do servidor de sessões](https://github.com/warpy-ai/ttyl/blob/main/docs/SESSION-SERVER.md): clientes que sabem quem mais está conectado, uma API versionada que se descreve, terminais na sessão de um parça que qualquer cliente pode abrir e que sobrevivem a um reinício, e o app do desktop se conectando ao ttyld de outra máquina.

## A API {#the-api}

A API HTTP do ttyld no socket Unix é o que o app, a CLI, o `ttyl mcp` e um celular pareado usam. As mudanças chegam como eventos (`GET /v1/stream`). Veja `docs/SPEC.md` no repositório pra todas as rotas.
