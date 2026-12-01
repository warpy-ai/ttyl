---
title: A janela
description: A janela única do ttyl. Workspaces na barra de título, as sessões dos parças lado a lado, a coluna da Caixa de entrada à esquerda, a barra de entrada embaixo, e o ícone na barra de menus.
---

O ttyl vive numa janela comum do macOS, tipo um multiplexador de terminal onde cada parça é uma sessão. Os seus [workspaces](/docs/workspaces/) ficam na barra de título, as sessões dos parças se organizam embaixo deles, e a barra de entrada corre ao longo da parte de baixo.

![A janela do ttyl: workspaces na barra de título, três sessões de parças lado a lado, a barra de entrada embaixo](/shots/guide/layout-desktop.webp "Workspaces em cima, sessões no meio, uma barra de entrada embaixo.")

A janela abre quando o app inicia. [[⌥Space]], um clique no ícone da barra de menus, [[⌘Tab]] ou o ícone no Dock trazem ela pra frente com a barra de entrada pronta; [[⌥Space]] de novo, com ela no teclado, guarda a janela. Fechar só esconde: o ttyl continua rodando na barra de menus, e toda notificação ou pedido de parça abre a janela no que ele cita.

## A barra de título {#the-title-bar}

- **Workspaces**: uma cápsula com os seus [workspaces](/docs/workspaces/), numerados a partir do `1` sem limite, cada um com os ícones dos parças; os que não cabem se dobram num `…`. O atual mostra ícones em tamanho cheio; os outros ficam menores e apagados.
- Botão da **Caixa de entrada** (ou [[⌘B]]): mostra a [coluna da Caixa de entrada](/docs/inbox/#the-inbox-column) à esquerda.
- **Claro / escuro**: segue o sistema até você escolher um.

Passe o mouse num ícone pra ver `#3 research · rodando · 2 min` e a nota atual do parça.

| Entrada | Resultado |
| --- | --- |
| Clicar num ícone | Abre ou foca a sessão do parça, chama ele, torna o workspace dele o atual. |
| [[⌘]]-clique | Põe o parça num destino em grupo (ou tira). |
| Clique duplo | Expande a sessão por cima das outras. |
| Clique direito | Renomear · Minimizar · Mover pro workspace · Arquivar parça. |
| Arrastar pra barra | Anexa a sessão do parça [como contexto](/docs/input-bar/#give-a-mate-another-mates-work). |

## Sessões {#sessions}

Cada parça aberto é uma sessão, lado a lado com as outras: um cabeçalho com glifo, número, nome e status, depois uma fileira de abas. **Stream** (a conversa) vem sempre primeiro; os terminais do parça, um comando rodando e o Neovim ficam do lado. Veja [Sessões e organização](/docs/boxes-and-tiling/).

## A barra de entrada {#the-input-bar}

Centralizada na parte de baixo da janela. Da esquerda pra direita:

1. **`2 precisam de você ⌘0`**: aparece quando tem parça precisando de você, e abre a [pilha da caixa de entrada](/docs/inbox/#open-the-stack).
2. **Fichas de destino**: pra quem vai a próxima mensagem (`#3 research`, `all` ou `novo`).
3. **O campo**: até seis linhas, depois rola.
4. **Parar** `■`: enquanto um parça chamado está trabalhando.
5. **Uso**: quanto da janela do seu plano já foi usado, depois que passa da metade.
6. **Seletor de modelo**: agente, modelo, esforço e permissões do parça chamado.
7. **Microfone**: mostra o modo de [voz](/docs/voice/).

Veja [barra de entrada](/docs/input-bar/) pra tudo que o campo faz.

## Status de relance {#status-at-a-glance}

| Status | Anel |
| --- | --- |
| `running` | A borda do ícone enche e esvazia, no sentido horário |
| `waiting` | Parado; um ponto na cor do parça pra resposta não lida |
| `ask` | Respira em âmbar, selo `?` |
| `stalled` | Tracejado |
| `error` | Selo `!` vermelho, uma tremida |
| Depois | Meia-lua cor de areia no ícone |

O status nunca depende só da cor: cada estado também tem forma ou movimento próprios. Um parça pode pôr um emoji de selo no ícone (um por vez, nunca por cima de um erro), que some com o próximo status.

## Folhas {#sheets}

Ajustes e a configuração inicial abrem como uma folha dentro da janela, por cima das sessões. [[Esc]] ou `×` fecha, e a barra de entrada volta a ficar com o teclado.

## O ícone na barra de menus {#the-menu-bar-icon}

Uma meia-lua com uma estrela. Clique pra mostrar ou esconder a janela. Clique direito (ou [[⌥]]-clique) pro menu:

```text
Novo parça                   ⌘N
Abrir a janela do ttyl       ⌥Space
Tirar um print (os dois ⇧)
Organizar janelas            ⌥⌘A
Workspaces…  Daily do time
Skills…  Rotinas…  Perfis…  Apps…  Celular…
Reabrir ›                    parças arquivados nos últimos 30 dias
Voz: Desligado ›             Desligado · Segurar para falar (⌃⌥Space) · Microfone aberto ⌥⌘V
Ler respostas em voz alta ›  Desligado · Quando eu falar · Curto · Toda resposta · Parar de falar
Vozes e notificações…
Configuração…  Sobre o ttyl
Sair do ttyl                 ⌘Q
```

Cada item abre a janela no que ele cita. O selo do ícone conta os parças em `ask` (âmbar) ou `error` (vermelho).
