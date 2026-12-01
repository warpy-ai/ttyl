---
title: Comandos e paleta
description: Comandos de barra na barra de entrada, os comandos do próprio Claude Code, comandos de plugins e a paleta de comandos ⌘K.
---

## Comandos de barra {#slash-commands}

Uma linha que começa com `/` é um comando, não uma mensagem, igual no Claude Code. Digitar `/` abre uma lista com todos os comandos; depois do nome, ela oferece os argumentos. Uma nota curta acima da barra diz o que aconteceu.

| Comando | Faz |
| --- | --- |
| `/workspace create [name]` | Abre o formulário de [workspace novo](/docs/workspaces/#create-a-workspace). |
| `/workspace <n>` | Troca pro workspace `n`. |
| `/workspace settings [n]` | Abre os ajustes dele. |
| `/workspace remove <n>` | Remove ele; os parças vão pro 1. |
| `/model opus\|sonnet\|haiku\|default` | Troca o modelo do parça chamado. Também `codex`, `gemini`… |
| `/stop` | Para o turno do parça chamado, igual a [[⌘.]]. |
| `/rename <name>` | Renomeia o parça chamado. `/rename -` tira o nome. |
| `/branch <name>` | Uma branch em todos os repositórios em que o parça chamado tem worktree. |
| `/helper [model] <task>` | Inicia um [ajudante](/docs/helpers/) pro parça chamado. |
| `/settings [tab]` | Abre o painel de ajustes. |
| `/plugin` | Lista os [plugins](/docs/plugins/). |
| `/plugin add <source> [plugin]` | Adiciona um plugin do Claude Code pra todos os parças. |
| `/plugin remove <name>` | Remove ele. |

![O menu de barra: /plugin, comandos do pstack, /goal, /compact, /clear, /context, /btw, /review](/shots/guide/commands-slash.webp)

Pra mandar uma linha que começa com `/` como texto comum, comece com `\`:

```text
\/etc/hosts está errado na máquina do CI
```

## Os comandos do próprio Claude Code {#claude-codes-own-commands}

Os comandos que a sessão do Claude Code de cada parça informa também estão na lista. A linha vai pros parças chamados do jeito que você digitou, e o Claude Code roda ela.

| Comando | Faz |
| --- | --- |
| `/goal <criteria>` | Segue trabalhando por vários turnos até os critérios serem cumpridos. `/goal` mostra, `/goal clear` descarta. |
| `/compact` | Resume a conversa pra liberar contexto. |
| `/clear` | Começa uma sessão do zero. A janela guarda o histórico. |
| `/context` | Mostra quanto da janela de contexto está em uso. |
| `/btw <question>` | Uma pergunta rápida de lado que não muda a tarefa. |

```text
/goal todos os testes passam e o PR está aberto
```

Comandos que só fazem sentido no terminal (`/login`, `/config`) e os que o ttyl tem versão própria (`/model`) ficam de fora.

## Comandos de plugins {#plugin-commands}

Os [plugins](/docs/plugins/) adicionam seus comandos e skills como `/<plugin>:<nome>`, listados embaixo dos nativos com as dicas de argumentos:

```text
/pstack:unslop src/app.ts
```

Eles vão pro parça chamado do jeito que você digitou, e o Claude Code roda.

## A paleta de comandos {#the-command-palette}

[[⌘K]] em qualquer janela do ttyl abre uma lista pesquisável com tudo que o app faz, logo acima da barra de entrada.

| Seção | Ações |
| --- | --- |
| Parças | Falar com um parça, abrir a janela dele, parar ou arquivar; iniciar um novo; a caixa de entrada; mandar mensagem pra todos. |
| Workspaces | Trocar, criar ou configurar um workspace. |
| Janelas | Organizar, minimizar ou alternar janelas. |
| Ajustes e comandos | Toda aba de ajustes e todo comando `/`. Escolher um comando coloca ele no campo pros argumentos. |

Digite pra filtrar: toda palavra precisa bater, e os rótulos que começam com o que você digitou vêm primeiro. [[↑]] [[↓]] movem, [[⏎]] roda, [[Esc]] ou [[⌘K]] fecha.

![A paleta ⌘K acima da barra de entrada](/shots/guide/commands-palette.webp)
