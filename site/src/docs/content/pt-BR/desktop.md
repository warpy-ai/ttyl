---
title: A mesa
description: A barra de entrada, a fileira de workspaces ao lado, as janelas dos parças acima, a pílula quando a barra está escondida, e o ícone na barra de menus.
---

O ttyl não tem janela principal. Tudo fica na tela onde está o seu Dock, em três camadas: a barra de entrada embaixo, os seus parças ao lado dela, e as janelas deles acima.

![Duas janelas de parça lado a lado acima da barra de entrada, com dois workspaces de ícones ao lado da barra](/shots/guide/layout-desktop.webp "Janelas organizadas acima da barra; workspaces 1 e 2 à direita.")

## A barra de entrada {#the-input-bar}

720 px de largura, centralizada, logo acima do Dock. Ela segue o Dock de tela em tela; com o Dock escondido, abre na tela embaixo do ponteiro. Arraste a alça à esquerda dela pra colocar em qualquer outra tela; ela fica lá enquanto aquela tela estiver conectada, e um clique duplo na alça manda de volta pra tela do Dock.

A barra é uma janela comum: traga outro app pra frente e ela vai pra trás, igual às janelas dos parças. [[⌥Space]], [[⌘Tab]] ou o ícone do ttyl no Dock trazem ela de volta pra frente. Da esquerda pra direita:

1. **Fichas de destino**: pra quem vai a próxima mensagem (`#3 research`, `all` ou `novo`).
2. **O campo**: até seis linhas, depois rola.
3. **Parar** `■`: enquanto um parça chamado está trabalhando.
4. **Seletor de modelo**: modelo, esforço e permissões do parça chamado.
5. **Microfone**: mostra o modo de [voz](/docs/voice/).

Veja [barra de entrada](/docs/input-bar/) pra tudo que o campo faz.

## A fileira de workspaces {#the-workspace-row}

À direita da barra, uma cápsula de vidro guarda os seus [workspaces](/docs/workspaces/), numerados de `1` a `9`. Cada um mostra os ícones dos parças com o número e um anel de status. O workspace atual mostra ícones em tamanho cheio; os outros ficam menores e apagados. Passe o mouse num ícone pra ver `#3 research · rodando · 2 min` e a nota atual do parça.

| Entrada | Resultado |
| --- | --- |
| Clicar num ícone | Abre ou foca a janela, chama aquele parça, troca pro workspace dele. |
| [[⌘]]-clique | Põe o parça num grupo (ou tira dele). |
| Clique duplo | Expande a janela dele por cima das outras. |
| Clique direito | Renomear · Minimizar · Mover pro workspace · Fechar parça. |
| Arrastar pra barra | Anexa a janela do parça [como contexto](/docs/input-bar/#give-a-mate-another-mates-work). |

## Status de relance {#status-at-a-glance}

| Status | Anel | Ponto na pílula |
| --- | --- | --- |
| rodando | Gira na cor do parça | Azul |
| esperando | Parado | Cinza clarinho |
| perguntando | Pulsa em âmbar, selo `?` | Âmbar |
| travado | Vazado | Anel vazado |
| erro | Selo vermelho, uma tremida | Vermelho |
| Depois | Meia-lua cor de areia no ícone | Anel cor de areia |

O status nunca depende só de cor: cada estado também tem forma ou movimento próprios. Um parça pode pôr um emoji de selo no ícone (um por vez, nunca por cima de um erro), que some no próximo status.

## A pílula {#the-pill}

Esconda a barra ([[⌥Space]], ou [[Esc]] com a barra vazia) e uma pílula pequena fica onde ela estava: uma tecla `⌥`, a palavra `space` e um ponto por parça.

![A pílula ⌥ space acima do Dock do macOS com cinco pontos de status](/shots/guide/pill.webp)

- As janelas e a roda se escondem com a barra e voltam pro lugar quando ela abre.
- Clique na pílula pra abrir a barra. Ela nunca rouba o foco do app em que você está.
- Quando algo precisa de você, passar o mouse nela faz crescer a [ilha](/docs/inbox/#the-island).

## O painel {#the-panel}

Ajustes, configuração inicial, o formulário de workspace e o [modo foco](/docs/focus-mode/) abrem todos no mesmo lugar: um painel logo acima da barra, da largura dela. [[Esc]] ou `×` fecha.

## O ícone na barra de menus {#the-menu-bar-icon}

Uma meia-lua com uma estrela. Clique pra mostrar ou esconder a barra. Clique direito (ou [[⌥]]-clique) pro menu:

```text
Novo parça                   ⌘N
Mostrar a barra              ⌥Space
Organizar janelas            ⌥⌘A
Manter parças na frente
Workspaces…  Time…  Daily do time
Plugins…  Rotinas…  Perfis…  Apps…  Celular…
Reabrir ›                    parças fechados nos últimos 30 dias
Voz: Desligado ›             Desligado · Segurar para falar (⌃⌥Space) · Microfone aberto ⌥⌘V
Ler respostas em voz alta ›  Desligado · Quando eu falar · Curto · Toda resposta · Parar de falar
Vozes e notificações…
Configuração…  Sobre o ttyl
Sair do ttyl                 ⌘Q
```

O selo dele conta os parças perguntando (âmbar) ou com erro (vermelho).
