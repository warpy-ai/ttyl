---
title: Studio
description: Veja os personagens, a arte, as telas e os documentos de um jogo no painel lateral, e rode os comandos dele, enquanto os parças trabalham.
---

O Studio é uma aba do [painel lateral](/docs/boxes-and-tiling/#the-side-panel), na sessão de cada parça e na do Capitão. Abra o painel com [[⌥⌘B]] e aperte [[S]].

A lista da esquerda tem tudo que o jogo nomeia: [[↑]] [[↓]] ou [[K]] [[J]] andam por ela, e cada coisa aparece na direita quando você chega nela. Pixel art pequena cresce em passos inteiros, então continua nítida; clique numa imagem pra ver de perto.

## Configure um jogo {#set-up-a-game}

Um jogo aparece quando a pasta dele tem um `studio.json`. Sem nenhum, o Studio mostra um botão que pede pro parça escrever. Ele é assim, com caminhos relativos à pasta do jogo:

```json
{
  "name": "Pixel Duel",
  "items": [
    { "id": "ember", "name": "Ember", "kind": "Fighters", "path": "art/ember.png", "note": "Fast. Many small hits." },
    { "id": "title", "name": "Title", "kind": "screen", "path": "docs/title.png" },
    { "id": "design", "name": "Game design", "kind": "doc", "path": "docs/design.md" }
  ],
  "commands": [
    { "name": "Play", "run": "godot --path game" },
    { "name": "Test the fighters", "run": "sh test.sh" }
  ]
}
```

- `kind` é o título em que o item entra. `art`, `screen` e `doc` têm nome próprio; qualquer outro aparece como você escreveu. Sem ele, o ttyl vai pelo tipo do arquivo.
- `note` é uma linha mostrada acima do item.
- Um workspace pode ser um jogo só, ou uma pasta com um jogo em cada pasta dentro dela.
- Imagens aparecem até 16 MB, e documentos até 2 MB.

## Comandos {#commands}

Um comando roda na pasta do jogo, numa aba de terminal só dele, quando você clica. Um parça não consegue rodar pelo Studio.

## Quando um parça te mostra algo {#when-a-mate-shows-you-something}

Parças Claude, Codex e ACP têm a ferramenta `studio`. Com ela, um parça abre uma coisa na própria aba Studio, com uma linha sobre o que mudou. Vale pra qualquer arquivo nas pastas dele, listado ou não. Ela nunca rouba o teclado e, se você usou o painel durante aquele turno, a aba espera atrás de um ponto.
