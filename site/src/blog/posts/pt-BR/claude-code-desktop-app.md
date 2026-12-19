---
title: Um app de desktop pro Claude Code: o que o ttyl acrescenta à CLI
description: O ttyl é um app de desktop que roda o Claude Code que você já tem, sem modificar, e acrescenta uma galera de parças, uma barra de entrada só, um roteador, um mapa da galera e acesso pelo celular. O que ele acrescenta, o que não muda e pra quem serve.
date: 2026-12-19
author: Lucas Oliveira
---

Se você usa o Claude Code, você já tem a parte que importa: o agente. O ttyl não substitui ele. É um app de desktop pra macOS, Windows e Linux que roda o `claude` que você já instalou e logou com `claude auth login`, pelo Claude Agent SDK, e coloca ele numa janela com mais algumas coisas em volta.

Esta página é sobre essas outras coisas. Não é uma análise da CLI do Claude Code, que faz o que a Anthropic diz que faz.

## O que continua igual {#what-stays-the-same}

- **O Claude Code é o agente.** O ttyl usa o seu próprio binário `claude`. Não traz modelo nem agente próprio.
- **Sua assinatura.** Você loga uma vez no Claude Code. O ttyl nunca lê, copia nem guarda credenciais.
- **Sua máquina.** As sessões rodam na sua máquina, nos seus diretórios.
- **Grátis e open source.** Apache 2.0. Não existe nuvem do ttyl no meio.

## O que o ttyl acrescenta {#what-ttyl-adds}

**Uma galera, não uma sessão só.** Cada conversa é um *parça*: uma sessão do Claude Code com número, nome, cor e status (`rodando`, `esperando`, `perguntando`, `travado`, `erro`). Dá pra ter vários ao mesmo tempo, numa janela só, lado a lado. A [caixa de entrada](/docs/inbox/) separa eles em *Precisam de você*, *Trabalhando*, *Depois* e *Resolvidos*.

**Uma barra de entrada só.** `@code conserta o teste instável`, `⌘2 roda de novo`, `@all como está todo mundo?`. Quem ouve você faz parte da frase. Veja a [barra de entrada](/docs/input-bar/).

**Um roteador.** Escreva num projeto sem citar ninguém e algumas regras fixas, e depois uma chamada rápida a um agente, decidem quem ouve você, ou se é hora de abrir um parça novo. [Como ele decide](/blog/the-router/), inclusive como ele erra e como desfazer.

**Um mapa da galera.** Num workspace de [time de código](/docs/coding-team/), um mapa da galera nomeia as etapas (`triage`, `implement` e `review` por padrão), quem cuida de cada uma e pra onde o trabalho vai depois, e a visão Crew mostra as execuções passando por elas. O Crew vem ligado por padrão; a chave fica nos Ajustes.

**Pedidos que acham você.** O parça que precisa de um sim, de uma resposta ou de um merge contorna a aba dele em âmbar. Aprovar exige [[⌘ ⏎]], pra terminar uma frase não aceitar nada sem querer.

**Voz.** Aperta pra falar ou microfone aberto, transcrito localmente com Whisper.

**Seu celular.** Pareie um celular pelo Tailscale pra ler seus parças e responder aos pedidos deles quando você estiver longe do computador. Vem desligado até você ligar. Veja o [acesso pelo celular](/docs/phone/).

**Outros agentes na mesma galera.** Codex, Gemini CLI, Cursor, OpenCode e outros rodam como parças ao lado do Claude Code, cada um na própria CLI e no próprio login. Dá pra ignorar isso e usar só o Claude Code.

## O que o ttyl não faz {#what-it-does-not}

- Ele não muda como o Claude Code funciona dentro de uma sessão. O que o Claude Code faz sozinho, um parça Claude faz do mesmo jeito.
- É um app de desktop, não um programa de terminal. Se você quer seus agentes dentro do terminal, o ttyl não entrega isso; olhe um multiplexador como o [herdr](/blog/herdr-alternative/).
- O app de iPhone ainda não saiu; o pareamento e a API do celular já estão no app de desktop.
- É software em beta.

## Pra quem é {#who-it-is-for}

Se você roda uma sessão do Claude Code por vez num terminal e isso funciona pra você, talvez não precise disso. Se você vive perdendo a conta de qual dentre vários agentes terminou, travou ou está esperando você, é esse o problema pro qual o ttyl foi feito: passa a bola, e fica sabendo depois.

[Baixe o ttyl](/pt-BR/download/) ou leia a [introdução](/docs/introduction/).

> O ttyl não tem vínculo com a Anthropic. O Claude Code é produto da Anthropic; o ttyl roda ele sem modificar.
