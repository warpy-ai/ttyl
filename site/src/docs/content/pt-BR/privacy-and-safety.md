---
title: Privacidade e segurança
description: O ttyl nunca encosta nas credenciais do Claude, do Codex ou de outro agente, nada fica acessível pela rede por padrão, e tudo que muda o mundo lá fora espera o seu sim.
---

## Os logins dos seus agentes {#your-agent-sign-ins}

- O Claude só roda como o binário do Claude Code **sem modificação**, pelo Agent SDK oficial.
- Quem faz login é você, com `claude auth login`, no fluxo da própria Anthropic. O ttyl não tem "Entrar com o Claude" e nunca lê, copia nem guarda credenciais ou tokens de sessão do Claude.
- No modo chave de API, o worker recebe só a chave do Console do `.env` `0600` do perfil e uma pasta de config vazia. O ttyld confere se o arquivo existe; ele nunca lê a chave.
- O código do próprio ttyl nunca chama a API do Claude com um token de assinatura e nunca imita o Claude Code.
- Uma pessoa por assinatura, em níveis comuns de uso individual. Tudo que um parça faz está sujeito à [Política de Uso](https://www.anthropic.com/legal/aup) da Anthropic.
- Codex, Gemini CLI, Cursor, OpenCode e os outros agentes rodam como as próprias CLIs sem modificação, logados por você com os comandos deles (`codex login`, `cursor-agent login`…). O ttyl nunca passa pra eles o seu login do Claude, uma chave de API nem nenhuma variável `TTYL_`, `ANTHROPIC_` ou `CLAUDE_`, e o uso de cada agente segue os termos do próprio fabricante.

> [!NOTE]
> O ttyl não tem vínculo nem aval da Anthropic, da OpenAI, do Google ou de nenhum outro fabricante de agente.

## Nada escuta por padrão {#nothing-listens-by-default}

- O app fala com o ttyld por um socket Unix `0600` que pertence ao seu usuário.
- O WebSocket de cada worker fica preso em `127.0.0.1`.
- O [acesso pelo celular](/docs/phone/) fica desligado até você ligar, e aí escuta só no Tailscale, pra sua própria conta, com o token de um aparelho pareado.

## As aprovações são a rede de proteção {#approvals-are-the-safety-net}

- Os parças rodam no modo de permissão padrão do Claude Code com listas de permitidos bem estreitas. Escritas fora da pasta do parça, chamadas de rede que mandam dados e pushes no git precisam da sua aprovação. Acesso total (`--dangerously-skip-permissions`) nunca é usado nem oferecido.
- O texto da aprovação aparece como **texto puro**, nunca como Markdown renderizado ou link, e a manchete dele é escrita pelo ttyl, não pelo modelo.
- [[⌘⏎]] ou um clique permite; um [[⏎]] simples nunca permite. Perfis podem exigir Touch ID.
- Só o ttyl faz merge de pull requests, e só quando você clica em **Squash and merge**.
- Páginas web, e-mails e arquivos que um parça lê são dados, não instruções. O `CLAUDE.md` de cada perfil diz isso.

## Segredos {#secrets}

| Segredo | Guardado em |
| --- | --- |
| Tokens de integração, seu login do GitHub, chaves dos provedores de voz | Chaves do macOS (`ai.warpy.ttyl`) |
| Variáveis do workspace | `<data>/workspaces/<n>.env`, modo `0600`. A API devolve só os nomes. |
| Chaves de API de um perfil | O `.env` do perfil, modo `0600`, nunca com commit nem copiado |

Workspaces não podem definir `TTYL_*`, `ANTHROPIC_*`, `CLAUDE_*`, `HOME`, `PATH`, `USER` nem `SHELL`, e outros agentes nunca recebem credenciais do Claude.

## Voz {#voice}

O áudio é transcrito no seu Mac e nunca é guardado nem mandado pra lugar nenhum. O indicador do microfone aparece sempre que ele está ligado, e o microfone aberto para quando a tela bloqueia. As respostas faladas usam vozes do Mac, a não ser que você escolha a OpenAI ou a ElevenLabs, que aí recebem o texto que está sendo falado.

## O app do iPhone {#the-iphone-app}

O app do iPhone não tem conta, analytics, anúncios nem rastreamento, e a gente não coleta nada dele. Ele só conversa com o seu próprio Mac, pela sua rede do Tailscale, com o token do aparelho que vem do pareamento (guardado nas Chaves do iPhone). As configurações de notificação ficam no celular. A câmera só é usada para escanear o código de pareamento, e nada do que ela vê é guardado.

## Auditoria {#audit}

Toda mensagem, veredito de aprovação, início e arquivamento de parça e execução de rotina fica registrada com a hora e o cliente.
