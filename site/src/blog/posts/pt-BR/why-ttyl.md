---
title: Por que o ttyl: uma galera, não um cockpit
description: O que é o ttyl, por que ele existe e onde ele fica entre as IDEs, as salas de controle de agentes e os companheiros de IA que disputam como a gente trabalha com agentes de código.
date: 2026-12-02
author: Lucas Oliveira
---

Os agentes de código ficaram bons o bastante pra receber trabalho. Não "completar a próxima linha": "pega essa issue, acha o bug, escreve o teste, abre o PR". Quando isso aconteceu, a parte difícil do meu dia deixou de ser digitar código. Virou acompanhar cinco agentes ao mesmo tempo: qual terminou, qual travou, qual está esperando um sim meu e de qual eu esqueci faz uma hora.

Toda ferramenta que eu testei respondia isso do mesmo jeito: mais uma tela pra ficar olhando. O ttyl é a minha tentativa de uma resposta diferente. Passa a bola, e fica sabendo depois.

## O que é o ttyl {#what-ttyl-is}

O ttyl (*talk to you later*, "até mais") é um app de desktop open source (macOS, Windows e Linux) que transforma seus agentes de código numa galera. Cada conversa é um **parça**: uma sessão de agente de verdade rodando na sua máquina, com nome, número, cor e um status que você lê de relance.

- **Uma barra pra todo mundo.** `@code arruma o teste instável`, `⌘2 roda de novo`, `@all como tá todo mundo?`. Quem te ouve faz parte da frase.
- **Status, não transcrições.** Cada parça está `rodando`, `esperando`, `perguntando`, `travado` ou com `erro`. A [caixa de entrada](/docs/inbox/) separa todos em *Precisa de você*, *Trabalhando*, *Depois* e *Resolvidos*, então você olha pra quem precisa de você e ignora o resto.
- **Perguntas, com um sim de verdade.** Os parças fazem sozinhos o trabalho local e reversível. Qualquer coisa que envia, apaga, faz push ou gasta espera por você, e aprovar exige [[⌘ ⏎]], então terminar uma frase não aceita nada sem querer.
- **Voz.** Segurar para falar ou microfone aberto, transcrito localmente pelo Whisper. Nada do que você fala sai do Mac pra ser entendido.
- **Os agentes que você já paga.** Um parça pode rodar Claude Code, Codex, Gemini CLI, Cursor, OpenCode, GitHub Copilot, Goose, Qwen Code, Kimi Code ou Antigravity, e uma mesma galera pode misturar todos. Cada um é a CLI sem modificação, com o seu login. O ttyl nunca lê, copia ou guarda as credenciais deles.
- **Um time de código, se você quiser.** Três parças, [pm, eng e review](/docs/coding-team/), levam uma issue até um pull request. Você só faz o merge.

Mais ou menos assim, em um minuto:

```figure crew-replay
```

É grátis, Apache 2.0, e roda no seu Mac. Não tem nuvem do ttyl no meio do caminho.

## A guerra dos agentes, por alto {#the-agent-wars}

Todo mundo construindo nesse espaço concorda que agentes são o futuro da programação. A discordância é sobre onde você, a pessoa, fica. Eu vejo três turmas.

**A turma das IDEs.** O agente mora dentro do editor. O Cursor deixou isso famoso, e agora todo editor tem um painel de chat e um modo agente. É o modelo cockpit: você senta na frente do código, o agente senta do seu lado, e os dois olham pro mesmo arquivo. É ótimo quando você quer estar no código. Fica estranho quando você tem quatro agentes fazendo quatro coisas diferentes e você está numa reunião.

**A turma das salas de controle.** A onda mais nova roda vários agentes em paralelo, cada um no seu worktree, com um painel de sessões: os apps desktop do Claude Code e do Codex, Conductor, Orca, t3code, herdr e outros. Eles são bons de orquestração. Começam agentes, isolam cada um, mostram diffs e ajudam no merge. Mas continuam sendo telas de transcrição. Pra saber o que está acontecendo, você tem que ir lá olhar.

**A turma dos companheiros.** Do outro lado estão os assistentes persistentes, com nome, rosto e memória, que moram onde você conversa: o Grok Bot da xAI, o Hermes Agent, o OpenClaw. Eles parecem alguém. Mandam mensagem, lembram de você e aparecem no Slack. Mas na maior parte rodam na nuvem de outra empresa, no modelo dessa empresa, e não são as CLIs de código que você já configurou na sua máquina.

E tem uma quarta briga, mais quieta, por baixo das três: cada laboratório de modelos gostaria que você usasse só o agente dele, no app dele.

## Duas perguntas {#two-questions}

Quando a gente mapeou umas vinte dessas ferramentas, duas perguntas organizaram tudo melhor do que qualquer lista de recursos:

1. **Orquestração.** Quão bem ela roda vários agentes ao mesmo tempo? Worktrees separados, passar trabalho de um agente pro outro, mandar uma mensagem pra um, alguns ou todos, um merge que você aprova.
2. **Presença.** Parece uma galera com quem você conversa, ou uma ferramenta que você opera? Nomes, status que você lê sem abrir nada, voz, perguntas que te acham na hora certa, memória.

```figure where-ttyl-sits
```

IDEs e salas de controle são fortes em orquestração e fracas em presença. Os companheiros são o contrário. O ttyl foi feito pro canto superior direito desde o primeiro dia: a orquestração de uma sala de controle, com parças que se comportam como colegas.

Esse canto está ficando mais cheio, e isso é um bom sinal. Os companheiros estão aprendendo a programar, e as salas de controle estão ganhando personalidade. Então estar ali não é o argumento todo. O que faz o ttyl diferente é *como* ele chega lá.

## Nossas apostas {#what-were-betting-on}

**Os seus agentes, não os nossos.** O ttyl não vem com modelo nem com agente. Ele roda os agentes que você já escolheu e já paga, cada um com o login da própria CLI. Quando um agente melhor aparecer no mês que vem, ele vira mais uma opção no `/model`, não um motivo pra trocar de app.

**A sua máquina.** Os parças rodam no seu Mac, nas suas pastas, com as suas ferramentas. Perfis, memória, skills e rotinas são arquivos comuns que você pode ler e versionar. A fala é transcrita localmente.

**Open source.** Apache 2.0, do daemon até o site que você está lendo. Até onde a gente sabe, o ttyl é a única ferramenta open source, local e multiagente naquele canto superior direito.

**Atenção é o que falta.** A ideia não é olhar mais agentes. É olhar *menos*, e confiar que quem precisar de você vai avisar.

## O que o ttyl não é {#what-ttyl-is-not}

- **Não é uma IDE.** Uma sessão tem terminais e Neovim em abas porque às vezes você quer olhar, mas o ttyl não quer substituir o seu editor.
- **Não é um modelo nem uma nuvem.** Nenhum token passa pela gente. Seus agentes falam com os próprios provedores, do mesmo jeito que fazem no seu terminal.
- **Não é bot de app de chat.** Seus parças moram no seu Mac, não num canal de Telegram ou Slack. O acesso pelo celular passa pelo seu próprio Tailscale, até o seu próprio Mac.
- **Não é um gerenciador de frota.** O ttyl é feito pra uma galera que você conhece pelo nome, não pra cem agentes sem cabeça.

## Onde ele ainda deixa a desejar {#where-it-falls-short}

Sendo honesto sobre as lacunas: o app de iPhone está a caminho, mas o pareamento já funciona no app de desktop. Os builds de Windows e Linux são mais novos que o de macOS e ainda não são assinados. Os parças com Claude são os mais completos; os outros agentes têm a mesma barra, os mesmos status e as mesmas perguntas, mas menos extras. É software novo, e ele muda rápido.

## Por que "talk to you later" {#why-the-name}

Porque essa é a interação inteira. Você diz o que quer, pra um parça ou pra todo mundo, e vai fazer outra coisa. Eles trabalham, perguntam quando precisam e te contam quando terminam.

Se é assim que você quer trabalhar com agentes, [baixe o ttyl](/#start), leia a [documentação](/docs/) ou venha construir com a gente no [GitHub](https://github.com/warpy-ai/ttyl). É aqui neste blog que a gente vai escrever sobre o que lança, o que aprende e sobre o que muda de ideia.

Até mais.
