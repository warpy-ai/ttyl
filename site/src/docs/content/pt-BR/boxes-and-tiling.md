---
title: Sessões e organização
description: Todo parça aberto é uma sessão na janela, com a conversa, os terminais e o Neovim em abas. As sessões se organizam sozinhas lado a lado, nunca se sobrepõem, e você só dá uns ajustes.
---

## A sessão {#the-session}

Cada parça aberto é uma sessão na [janela](/docs/desktop/), um painel sólido lado a lado com os outros.

- **Cabeçalho**: o símbolo e o agente do parça, `#3 research`, o status em palavras, fichas de pull request, depois a fileira de abas, e abrir no editor, parar, minimizar, foco, expandir e esconder. O cabeçalho é a alça pra arrastar.
- **Status**: enquanto o parça trabalha, o cabeçalho diz o que está acontecendo agora, igual pra parças Claude, Codex e ACP:
  - a ferramenta que ele roda e há quanto tempo, e depois de um minuto se os processos dela estão trabalhando ou parados (`cargo test · 6m · parado`);
  - `Esperando o modelo · 14s` quando o modelo fica alguns segundos em silêncio;
  - `Finalizando` quando a resposta já chegou mas o turno não terminou;
  - fora isso, uma palavra pro que ele faz (`Pesquisando · 42s`).
- **Mensagens**: as suas alinhadas à direita num balão; as do parça como texto com Markdown, pra respostas longas lerem como notas. As respostas chegam palavra por palavra. Blocos de código vêm destacados, com um botão de copiar.
- **Passos**: enquanto o parça trabalha, os passos dele se dobram sob a conversa, e o passo em andamento conta o tempo (`cargo test · 6m 12s`). Uma resposta que levou mais de cinco segundos ganha um discreto `Trabalhou por 1m 04s`. Abra pra ver os passos e pra onde foi o tempo: `Esperou 2s · primeira saída em 14s · respondeu em 6s · terminou 3s depois`. Sem passos, passe o ponteiro por cima.
- **Trilho**: a partir de três mensagens, um tracinho por mensagem desce pela borda direita no lugar da barra de rolagem. Os tracinhos crescem quando o ponteiro chega perto; clique num pra pular pra aquela mensagem.
- **Rodapé**: cartões de aprovação e de pergunta, e fichas de [ajudantes e subagentes](/docs/helpers/).

### Texto amigo de dev {#developer-friendly-text}

As palavras de um parça são anotações de dev, então a sessão destaca o que você ia querer clicar ou ler como código, mesmo sem crase:

| Texto | Aparece como |
| --- | --- |
| `lib/ops`, `~/Library/Caches`, `CLAUDE.md` | Código inline (caminhos e nomes de arquivo) |
| `--strict`, `mate_id`, `open()`, `core::helpers` | Código inline (flags, identificadores, chamadas) |
| `#10` | Abre a aba daquele ajudante no painel lateral |
| `#3` | Abre a sessão daquele parça |
| `#880`, `owner/repo#880` | Abre no GitHub, no repo do último PR que o parça vinculou |
| `https://…` | Abre no navegador, mostrado curto (`owner/repo#79`) |

Todo link mostra pra onde vai ao passar o mouse, e nada abre sem um clique. Os cartões de aprovação ficam em texto puro.

## Abas: Stream, terminais e Neovim {#tabs-stream-terminals-and-neovim}

Embaixo do cabeçalho fica uma fileira de abas. **Stream**, a conversa, vem sempre primeiro. `+` (ou [[⌘T]]) abre um **Terminal** na worktree do parça, e também oferece **Rodar um comando…** (um servidor de dev, uma rodada de testes) e **Neovim…** num arquivo.

- [[⌃Tab]] passa pelas abas; [[⌘⇧W]] numa aba de terminal fecha ela.
- Os terminais rodam no `ttyld`, então sobrevivem a fechar a janela e repetem o histórico quando você volta.
- Um parça também pode abrir abas na própria sessão, tipo um servidor de dev ou um arquivo no Neovim. Essas nunca roubam o teclado: a aba mostra um ponto azul até você olhar.
- As abas de Neovim sabem de qual parça são, então o `ga` do [ttyl.nvim](/docs/neovim/) pergunta pro parça desta sessão sobre as linhas que você escolheu.

## Organização {#tiling}

Abrir uma sessão dá a ela um pedaço da janela; as outras deslizam pra abrir espaço. Elas dividem o espaço embaixo da barra de título e acima da barra de entrada, do lado da [coluna da Caixa de entrada](/docs/inbox/#the-inbox-column) enquanto ela aparece.

- Uma sessão ganha uma coluna só pra ela enquanto ainda couber uma com **320 pt** de largura. Depois disso, ela entra na coluna com menos sessões e elas empilham.
- Esconder uma sessão devolve o espaço dela pras vizinhas.
- As sessões deslizam pro lugar numa curva rápida com pouso suave, e as novas aparecem com um pulinho.

![Três sessões de parça lado a lado acima da barra de entrada](/shots/guide/tiles-three.webp)

## Trocar e redimensionar {#swap-and-resize}

| Entrada | Faz |
| --- | --- |
| Arrastar um cabeçalho pra outra sessão | Troca as duas de lugar. Solte em qualquer outro lugar e ela desliza de volta. |
| Arrastar o vão entre sessões | Move a divisão. Nenhuma sessão fica mais estreita que 320 pt nem mais baixa que 200 pt. |
| [[⌥⌘A]] | Iguala os pedaços e põe uma sessão expandida de volta. |
| [[⌥⌘M]] | Esconde todas as sessões. Aperte de novo, sem nenhuma aparecendo, e as mesmas voltam pro lugar. |

![Uma sessão de parça sendo arrastada pelo cabeçalho por cima de outra pra trocar as duas](/shots/guide/tiles-drag-swap.webp)

## Expanda uma sessão {#expand-one-session}

[[⌘⇧E]], um clique duplo no cabeçalho ou o botão de expandir fazem uma sessão cobrir a área inteira. As outras ficam no lugar atrás dela. De novo, ou [[⌥⌘A]], volta ao normal. Quer um parça logo acima da barra e mais nada? Isso é o [modo foco](/docs/focus-mode/).

![Uma sessão de parça expandida por toda a área acima da barra de entrada](/shots/guide/tiles-expanded.webp)

## Teclas {#keys}

| Teclas | Faz |
| --- | --- |
| [[⌘`]] | Foca a próxima sessão aberta. |
| [[⌘W]] / [[⌘M]] | Esconde a sessão focada. O parça segue trabalhando. |
| [[⌘T]] | Uma nova aba de terminal na sessão focada. |
| [[⌃Tab]] | A próxima aba. |
| [[⌘⇧W]] ou [[⌥]]-clique no `×` | Arquiva o parça (pergunta uma vez, depois ele salva a memória e sai da lista). Numa aba de terminal, [[⌘⇧W]] fecha a aba. |
| [[⌘J]] | Leva o teclado pra sessão do parça chamado; setas, Page Up/Down e espaço rolam. De novo pra voltar. |
| [[⌘L]] | Volta pra barra de entrada. |
