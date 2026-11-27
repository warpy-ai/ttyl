---
title: Janelas e organização
description: Todo parça aberto ganha uma janela. As janelas se organizam sozinhas acima da barra, nunca se sobrepõem, e você só dá uns ajustes.
---

## A janela {#the-box}

Cada parça aberto tem uma janela sólida com uma linha fininha na cor dele no topo.

- **Cabeçalho**: o símbolo do parça, `#3 research`, o status em palavras (`rodando · lendo 4 arquivos`), fichas de pull request, depois minimizar, foco, expandir e fechar. O cabeçalho é a alça pra arrastar.
- **Mensagens**: as suas alinhadas à direita num balão; as do parça como texto com Markdown, pra respostas longas lerem como notas. As respostas chegam palavra por palavra. Blocos de código vêm destacados, com um botão de copiar.
- **Linha de status**: enquanto o parça trabalha, um status animado no pé da conversa ("Analisando · lendo o código da organização · 42s"). Uma resposta que levou mais de cinco segundos ganha um discreto `Trabalhou por 1m 04s`.
- **Trilho**: a partir de três mensagens, um tracinho por mensagem desce pela borda direita no lugar da barra de rolagem. Os tracinhos crescem quando o ponteiro chega perto; clique num pra pular pra aquela mensagem.
- **Rodapé**: cartões de aprovação e de pergunta, e fichas de [ajudantes e subagentes](/docs/helpers/).

### Texto amigo de dev {#developer-friendly-text}

As palavras de um parça são anotações de dev, então a janela destaca o que você ia querer clicar ou ler como código, mesmo sem crase:

| Texto | Aparece como |
| --- | --- |
| `lib/ops`, `~/Library/Caches`, `CLAUDE.md` | Código inline (caminhos e nomes de arquivo) |
| `--strict`, `mate_id`, `open()`, `core::helpers` | Código inline (flags, identificadores, chamadas) |
| `#10` | Abre a aba daquele ajudante no painel lateral |
| `#3` | Abre a janela daquele parça |
| `#880`, `owner/repo#880` | Abre no GitHub, no repo do último PR que o parça vinculou |
| `https://…` | Abre no navegador, mostrado curto (`owner/repo#79`) |

Todo link mostra pra onde vai ao passar o mouse, e nada abre sem um clique. Os cartões de aprovação ficam em texto puro.

## Organização {#tiling}

Abrir uma janela dá a ela um pedaço da tela; as outras deslizam pra abrir espaço.

- Uma janela ganha uma coluna só pra ela enquanto ainda couber uma com **320 pt** de largura. Depois disso, ela entra na coluna com menos janelas e elas empilham.
- Esconder ou fechar uma janela devolve o espaço dela pras vizinhas.
- As janelas deslizam pro lugar numa curva rápida com pouso suave, e as novas aparecem com um pulinho.

![Três janelas de parça em três colunas iguais acima da barra de entrada](/shots/guide/tiles-three.webp)

## Trocar e redimensionar {#swap-and-resize}

| Entrada | Faz |
| --- | --- |
| Arrastar um cabeçalho pra outra janela | Troca as duas de lugar. Solte em qualquer outro lugar e ela desliza de volta. |
| Arrastar o vão entre janelas | Move a divisão. Nenhuma janela fica mais estreita que 320 pt nem mais baixa que 200 pt. |
| Arrastar a borda externa de uma janela | Encolhe ou estica aquele lado da área das janelas, por exemplo pra deixar uma coluna livre pro seu editor. Cada tela lembra as próprias bordas. |
| [[⌥⌘A]] | Iguala os pedaços, devolve a área inteira de cada tela, põe uma janela expandida de volta. |
| [[⌥⌘M]] | Esconde todas as janelas. Aperte de novo, sem nenhuma aparecendo, e as mesmas voltam pro lugar. |
| [[⌥⌘G]] | Junta as janelas abertas do workspace atual na tela da barra. Aperte de novo pra mandar cada uma de volta pra tela dela. |

![Uma janela de parça sendo arrastada pelo cabeçalho por cima de outra pra trocar as duas](/shots/guide/tiles-drag-swap.webp)

## Expanda uma janela {#expand-one-box}

[[⌘⇧E]], um clique duplo no cabeçalho ou o botão de expandir fazem uma janela cobrir a área inteira. As outras ficam no lugar atrás dela. De novo, ou [[⌥⌘A]], volta ao normal. Quer um parça logo acima da barra e mais nada? Isso é o [modo foco](/docs/focus-mode/).

![Uma janela de parça expandida por toda a área acima da barra de entrada](/shots/guide/tiles-expanded.webp)

## Teclas {#keys}

| Teclas | Faz |
| --- | --- |
| [[⌘`]] | Foca a próxima janela aberta. |
| [[⌘W]] / [[⌘M]] | Esconde a janela focada. O parça segue trabalhando. |
| [[⌘⇧W]] ou [[⌥]]-clique no `×` | Fecha o parça (pergunta uma vez, depois ele salva a memória). |
| [[⌘J]] | Leva o teclado pra janela do parça chamado; setas, Page Up/Down e espaço rolam. De novo pra voltar. |
| [[⌘L]] | Volta pra barra de entrada. |

## Telas e mesas {#screens-and-desktops}

As janelas são janelas comuns. Cada tela organiza as próprias janelas, e cada janela vive numa mesa do macOS.

- Arraste um cabeçalho pra outra tela e a janela entra na organização daquela tela.
- Mova uma janela pra outra mesa com o Mission Control; ela devolve o espaço onde estava.
- [[⌥Space]] (ou clicar em qualquer janela) traz pra frente todas as janelas desta mesa.
- **Manter parças na frente** no menu da barra de menus faz as janelas, a barra e a pílula flutuarem por cima de todos os apps. Vem desligado.
- As janelas reabrem na tela em que estavam por último. As janelas de uma tela desconectada vão pra tela da barra.
