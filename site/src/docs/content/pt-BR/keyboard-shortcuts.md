---
title: Atalhos de teclado
description: Todos os atalhos do ttyl num lugar só, agrupados por onde você usa.
---

A versão curta: [[⌥Space]] pra trazer a janela e digitar, `@nome` ou [[⌘1]]–[[⌘9]] pra escolher um parça, [[⌘0]] pro que precisa de você, [[⌥1]]–[[⌥9]] ou [[⌘⏎]] pra responder um, [[⌘K]] pra todo o resto. A paleta [[⌘K]] mostra o atalho de cada ação, então ela te ensina as teclas enquanto você usa.

## A janela e a barra de entrada {#the-window-and-the-input-bar}

| Teclas | Faz |
| --- | --- |
| [[⌥Space]] | Traz a janela pra frente de qualquer app, com a barra de entrada pronta. De novo, com ela no teclado, guarda a janela. |
| [[⌘Tab]] / o ícone no Dock | Traz a janela do ttyl pra frente. |
| [[⌘B]] | Mostra ou esconde a coluna da Caixa de entrada. |
| [[⌘L]] | Volta pra barra a partir de uma sessão, de uma folha ou da roda. |
| [[⌘K]] | A paleta de comandos. |
| [[⌘J]] | Leva o teclado pra sessão do parça chamado, pra rolar. De novo pra voltar. |
| [[Esc]] | Limpa o que você digitou, depois o destino, depois fecha a roda. |

## Escolha um parça {#pick-a-mate}

| Teclas | Faz |
| --- | --- |
| `@nome` em qualquer lugar / `nome,` no começo | Fala com aquele parça; a barra fica nele. |
| [[⌘1]]–[[⌘9]] | Troca pro parça 1–9 e abre a sessão dele. |
| `@all` | Todo parça aberto em todo workspace, numa roda. |
| `@workspace:N` | Só os parças do workspace N (ou `@workspace:nome`), numa roda. |
| [[⌘0]] | O Capitão, fixado ou não, num workspace com o Crew ligado; de novo, de dentro do painel dele, fecha. Nos outros, a caixa de entrada. |
| [[⌘N]] | Limpa o destino: a próxima mensagem começa um parça novo. |
| [[@]] | O seletor. [[↑]] [[↓]] movem, [[⇥]] ou [[⏎]] escolhem. |
| [[⌫]] com o campo vazio | Tira a última ficha de destino. |

## Escreva e mande {#write-and-send}

| Teclas | Faz |
| --- | --- |
| [[⏎]] | Manda. Pra um parça ocupado, entra na fila. |
| [[⇧⏎]] | Nova linha. |
| [[⌥⏎]] | Redireciona o turno em andamento em vez de entrar na fila. |
| [[⌘⏎]] | Manda pro segundo plano. Com o campo vazio: permite, ou faz merge. |
| [[⌘.]] | Para o turno do parça chamado. |
| [[↑]] / [[↓]] | Com o campo vazio, passa pelos prompts anteriores pra esse parça. |
| [[⌥↑]] | Traz de volta a mensagem mais nova da fila pra editar. |
| [[⌘S]] | Guarda o campo; com o campo vazio, restaura o guardado mais novo. |
| [[⌘V]] / [[⌘⇧V]] | Cola (texto longo vira arquivo) / cola direto no campo mesmo assim. |

## Responda um parça {#answer-a-mate}

| Teclas | Faz |
| --- | --- |
| [[⌥1]]–[[⌥9]] | Escolhe uma resposta sugerida. Numa sessão, [[1]]–[[9]] sozinhos também. |
| [[⌘⏎]] | Permite, ou faz merge. Na barra, só com o campo vazio. |
| [[⌘⌫]] | Nega e diz o que fazer no lugar, ou devolve um merge. Na barra, só com o campo vazio. |

## Caixa de entrada {#inbox}

| Teclas | Faz |
| --- | --- |
| [[⌘0]] | Abre ou fecha a pilha acima da barra. A linha destacada é o destino. |
| [[⌘B]] | A coluna da Caixa de entrada à esquerda. |
| [[↑]] [[↓]] | Move o destaque. |
| [[⌘O]] | Abre a sessão do parça destacado e marca como lido. |
| [[⌘E]] | Resolve. |
| [[⌘L]] | Depois: 1 hora, hoje à noite, amanhã 9:00, ou até mudar ([[1]]–[[4]]). |
| [[⇥]] / [[⇧⇥]] | Próximo grupo ou anterior. |

## Sessões {#sessions}

| Teclas | Faz |
| --- | --- |
| [[⌘`]] | Foca a próxima sessão aberta. |
| [[⌘W]] / [[⌘M]] | Esconde a sessão focada. |
| [[⌥⌘B]] | Abre ou fecha o [painel lateral](/docs/boxes-and-tiling/#the-side-panel), de um parça ou do Capitão. |
| [[⌥⌘E]] | O painel lateral por cima da conversa inteira, ou de volta. |
| [[⌘T]] | Uma nova aba de terminal no painel lateral. Com o painel aberto, a lista do `+`. |
| [[⌃Tab]] | A próxima aba do painel lateral. |
| [[⌘W]] no painel lateral | Fecha a aba da frente. |
| [[⌘⇧T]] | Traz de volta a última aba que você fechou. |
| [[⌘⇧E]] | Expande por cima da área das sessões, ou volta. |
| [[⌘⇧F]] | Liga ou desliga o modo foco. |
| [[⌥⌘A]] | Iguala todas as sessões e devolve uma expandida pro lugar. |
| [[⌥⌘M]] | Esconde todas as sessões. De novo, sem nenhuma aparecendo, traz as mesmas de volta. |
| [[⌘]]] / [[⌘[]] | Abre (ou próxima aba do) / fecha o painel lateral. |
| [[⌘⇧W]] | Arquiva o parça (confirme no cartão). Numa aba de terminal: fecha a aba. |

## Voz {#voice}

| Teclas | Faz |
| --- | --- |
| [[⌃⌥Space]] (segurando) | Segurar para falar; solte pra mandar. |
| [[⌥⌘V]] | Liga ou desliga o microfone aberto. |
| [[Esc]] | Cancela durante a janela de envio. |

## Linux no Wayland {#linux-on-wayland}

Desktops Wayland como Hyprland e GNOME não deixam um app pegar teclas dos outros apps, então o ttyl não consegue registrar as teclas globais dele lá. Ligue teclas a estes comandos no seu desktop. Eles chegam no app aberto pelo ttyld, então o app precisa estar aberto.

| Comando | Faz |
| --- | --- |
| `ttyl app toggle` | O que o [[⌥Space]] faz: a janela com a barra de entrada pronta, ou guarda ela quando já está no teclado. |
| `ttyl app talk start` | Segurar para falar: começa a gravar. |
| `ttyl app talk stop` | Para de gravar e manda. |
| `ttyl app talk toggle` | Começa, ou para e manda: pra um desktop que não roda um comando quando você solta a tecla. |
| `ttyl app open-mic` | O que o [[⌥⌘V]] faz: liga ou desliga o microfone aberto. |

### Hyprland e Omarchy {#hyprland-and-omarchy}

Ponha estas linhas no `~/.config/hypr/hyprland.conf` (no Omarchy, `~/.config/hypr/bindings.conf`):

```ini
bind = ALT, SPACE, exec, ttyl app toggle
bind = CTRL ALT, SPACE, exec, ttyl app talk start
bindr = CTRL ALT, SPACE, exec, ttyl app talk stop
```

O `bind` roda quando você aperta e o `bindr` quando solta, então segurar Ctrl+Alt+Espaço grava e soltar manda. Se o Hyprland não achar o `ttyl`, escreva o caminho completo.

### GNOME {#gnome}

1. Abra Configurações → Teclado → Ver e personalizar atalhos → Atalhos personalizados.
2. Adicione um atalho com o comando `ttyl app toggle` e aperte Alt+Espaço. O GNOME usa Alt+Espaço pro menu da janela, então substitua esse ou escolha outra tecla.
3. Adicione outro com o comando `ttyl app talk toggle` e aperte Ctrl+Alt+Espaço.

Os atalhos personalizados do GNOME só rodam quando você aperta a tecla, então lá o segurar para falar vira liga e desliga: aperte uma vez pra falar e de novo pra mandar.

## Mouse {#mouse}

| Entrada | Faz |
| --- | --- |
| Clicar no ícone de um parça na barra de título | Troca pra ele e abre a sessão dele. |
| [[⌘]]-clique num ícone | Põe ele num grupo. |
| Clique direito num ícone | Renomear, Minimizar, Mover pro workspace, Arquivar parça. |
| Clicar no nome de um workspace | Mostra aquele workspace. Clique direito pros ajustes dele. |
| Arrastar um cabeçalho pra outra sessão | Troca as duas de lugar. |
| Arrastar o vão entre sessões | Move a divisão. |
| Arrastar um ícone pra barra | Anexa a sessão daquele parça como contexto. |

## Estes docs {#these-docs}

| Teclas | Faz |
| --- | --- |
| [[⌘K]] ou [[/]] | Buscar. |
| [[⌘\]] | Esconde ou mostra a barra lateral. |
