---
title: Privacidade e segurança
description: O ttyl nunca encosta nas credenciais do Claude, do Codex ou de outro agente, nada fica acessível pela rede por padrão, e tudo que muda o mundo lá fora espera o seu sim.
---

## Os logins dos seus agentes {#your-agent-sign-ins}

Um parça roda no Claude Code, no Codex ou num agente que fala o [Agent Client Protocol](https://agentclientprotocol.com) (Gemini CLI, Cursor, OpenCode, Antigravity e outros). As mesmas regras valem pra todos:

- Cada agente roda como o próprio programa **sem modificação**, pela interface que o fabricante publica. O Claude Code roda pelo Agent SDK oficial, o Codex pelo `codex app-server`, e os outros pelo ACP.
- Quem faz login em cada agente é você, com o comando dele e no fluxo do próprio fabricante (`claude auth login`, `codex login`, `cursor-agent login`…). O ttyl não tem botão "Entrar com …" e nunca lê, copia nem guarda credenciais ou tokens de sessão de um agente.
- O código do próprio ttyl nunca chama a API de um modelo com o token da sua assinatura e nunca imita um agente.
- Nenhum agente recebe o login de outro. O Codex e os agentes ACP nunca recebem o seu login do Claude, uma chave de API nem nenhuma variável `TTYL_`, `ANTHROPIC_` ou `CLAUDE_`.
- O Claude no modo chave de API recebe só a chave do Console do `.env` `0600` do perfil e uma pasta de config vazia. O ttyld confere se o arquivo existe; ele nunca lê a chave.
- Uma pessoa por assinatura, em níveis comuns de uso individual. O que um parça faz segue os termos do agente dele, como a [Política de Uso](https://www.anthropic.com/legal/aup) da Anthropic pro Claude e os termos da OpenAI pro Codex.

> [!NOTE]
> O ttyl não tem vínculo nem aval da Anthropic, da OpenAI, do Google ou de nenhum outro fabricante de agente.

## Nada escuta por padrão {#nothing-listens-by-default}

- O app fala com o ttyld por um socket Unix `0600` que pertence ao seu usuário.
- O WebSocket de cada worker fica preso em `127.0.0.1`.
- O [acesso pelo celular](/docs/phone/) fica desligado até você ligar, e aí escuta só no Tailscale, pra sua própria conta, com o token de um aparelho pareado.

## As aprovações são a rede de proteção {#approvals-are-the-safety-net}

O modo de permissão de um parça (perguntar antes, aceitar edições, auto ou plano) é aplicado com os controles do próprio agente. Acesso total nunca é usado nem oferecido, em nenhum agente.

| Agente | Como o ttyl segura ele |
| --- | --- |
| Claude Code | O modo de permissão dele (padrão, aceitar edições, auto ou plano) com listas de permitidos bem estreitas. `--dangerously-skip-permissions` nunca é passado. |
| Codex | O sandbox e a política de aprovação dele: escrita só nas pastas do parça (só leitura no modo plano), sem internet (o proxy de rede dele só deixa os comandos chegarem ao socket de ferramentas do ttyl). No modo Automático, o Codex analisa os pedidos e pode aprovar ou negar cada um. Nos outros modos, os pedidos vêm pra você. Acesso total nunca é pedido. |
| Agentes ACP | Todo pedido de permissão que o agente manda vira o seu cartão de aprovação. O ttyl responde "permitir uma vez" ou "recusar uma vez", nunca "sempre". Ele escolhe o modo do próprio agente mais perto do modo do parça. |

- Escritas fora da pasta do parça, chamadas de rede que mandam dados e pushes no git precisam de aprovação. No modo Automático do Codex, o revisor dele pode tomar essa decisão.
- As ferramentas do próprio ttyl (resposta, handoff, status…) rodam sem cartão em todo agente. O resto passa pelas verificações do agente acima.
- O texto da aprovação aparece como **texto puro**, nunca como Markdown renderizado ou link, e a manchete dele é escrita pelo ttyl, não pelo modelo.
- [[⌘⏎]] ou um clique permite; um [[⏎]] simples nunca permite. Perfis podem exigir Touch ID.
- Só o ttyl faz merge de pull requests, e só quando você clica em **Squash and merge**.
- Páginas web, e-mails e arquivos que um parça lê são dados, não instruções. O `CLAUDE.md` de cada perfil diz isso, e todo agente recebe ele: o Claude Code carrega direto, e o Codex e os agentes ACP recebem como instruções.

## Segredos {#secrets}

| Segredo | Guardado em |
| --- | --- |
| Tokens de integração, seu login do GitHub, chaves dos provedores de voz | Chaves do macOS (`ai.warpy.ttyl`) |
| Variáveis do workspace | `<data>/workspaces/<n>.env`, modo `0600`. A API devolve só os nomes. |
| Chaves de API de um perfil | O `.env` do perfil, modo `0600`, nunca com commit nem copiado |

Workspaces não podem definir `TTYL_*`, `ANTHROPIC_*`, `CLAUDE_*`, `HOME`, `PATH`, `USER` nem `SHELL`. Cada agente guarda o próprio login na própria pasta de config, e nenhum recebe o de outro.

## Voz {#voice}

O áudio é transcrito no seu Mac e nunca é guardado nem mandado pra lugar nenhum. O indicador do microfone aparece sempre que ele está ligado, e o microfone aberto para quando a tela bloqueia. As respostas faladas usam vozes do Mac, a não ser que você escolha a OpenAI ou a ElevenLabs, que aí recebem o texto que está sendo falado.

## O app do iPhone {#the-iphone-app}

O app do iPhone não tem conta, analytics, anúncios nem rastreamento, e a gente não coleta nada dele. Ele só conversa com o seu próprio Mac, pela sua rede do Tailscale, com o token do aparelho que vem do pareamento (guardado nas Chaves do iPhone). As configurações de notificação ficam no celular. A câmera só é usada para escanear o código de pareamento, e nada do que ela vê é guardado.

## Auditoria {#audit}

Toda mensagem, veredito de aprovação, início e arquivamento de parça e execução de rotina fica registrada com a hora e o cliente.
