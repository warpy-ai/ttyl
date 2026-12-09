---
title: Suas sessões antigas, uma galera nova
description: Como o ttyl encontra as sessões de agentes que você já tem, guarda tudo num backlog, entrega pra um parça e propõe os parças que o projeto precisa.
date: 2026-12-08
author: Lucas Oliveira
---

Quando você chega num app como o ttyl, já tem semanas de trabalho espalhadas em outras ferramentas. Sessões do Claude Code, threads do Codex, umas conversas no Gemini CLI, cada uma numa pasta do seu disco, cada uma guardando uma decisão ou meio refactor que você não quer explicar de novo.

Começar uma galera do zero jogaria tudo isso fora. Então a primeira coisa que o ttyl faz é ir atrás disso. Este post conta como: como a gente importa sessões, como uma sessão vai parar na mão de um parça e como o ttyl propõe os parças que um projeto precisa.

## Achando o que você já tem {#finding-your-sessions}

A varredura lê, **no lugar onde estão**, os arquivos de sessão que o Claude Code, o Codex e o Gemini CLI já guardam no seu Mac. Pros agentes que falam o Agent Client Protocol, ela pergunta pro próprio agente, com `session/list`. Nada é copiado dessas pastas, e a varredura nunca lê os ids de conta que alguns desses arquivos carregam.

Toda sessão registra a pasta em que rodou. O ttyl sobe a partir dessa pasta até o `.git` mais próximo, e esse repositório é o projeto. Um worktree vinculado conta pro repositório de onde saiu, então cinco worktrees do mesmo repo são um projeto só, não cinco. A gente nunca roda `git` pra descobrir isso: lê o `.git` direto.

Você vê os candidatos, marca os que quer, e a importação roda em segundo plano:

```figure import-flow
```

A importação só olha os últimos 30 dias, pega no máximo as 100 conversas mais novas de cada projeto e guarda as 200 últimas mensagens de cada uma. Cada sessão é salva numa transação própria, então uma importação interrompida continua de onde parou. Importar de novo atualiza o que mudou e pula o resto.

## O backlog {#the-backlog}

Uma sessão importada ainda não é de ninguém. Ela fica no **backlog** do projeto, com o histórico e uma nota de onde veio: qual agente, qual pasta, quando foi usada pela última vez fora do ttyl.

O histórico fica guardado, mas não aparece na janela de nenhum parça, nem na contagem de não lidas, nem na caixa de entrada. Não é a conversa de ninguém. Mesmo assim dá pra buscar: o índice de busca que os parças usam pra saber quem sabe o quê também cobre as sessões do backlog, e é isso que deixa o [roteador](/blog/the-router/) achar uma sessão do backlog quando uma mensagem continua aquele trabalho.

Uma regra que a gente leva a sério: o ttyl nunca importa de volta as próprias sessões. Todo id de sessão que um worker do ttyl criou fica guardado, então a próxima varredura não confunde com uma sua.

## Entregando uma sessão pra um parça {#assigning-sessions}

Um parça **pega** uma sessão do backlog quando você arrasta a sessão até ele, ou quando o roteador decide que uma mensagem continua aquele trabalho. Em qualquer caso, um parça roda uma sessão por vez, então o pega espera o parça ficar livre, aí ele fecha a sessão em que estava e entra na nova.

Como ele continua depende do que dá pra fazer:

- **Mesmo agente, mesma pasta, transcrição quieta.** O parça retoma a conversa original do agente, na pasta em que ela rodou. "Quieta" quer dizer que ninguém escreveu na transcrição por 10 minutos. É assim que a gente garante que você e um parça nunca escrevem no mesmo arquivo ao mesmo tempo.
- **Qualquer outro caso.** Uma sessão do Codex entregue pra um parça no Claude, uma pasta que não existe mais, uma transcrição ainda sendo escrita. O parça recebe o histórico e um resumo curto, em vez de uma retomada nativa. Ele lê a mesma história, só que não é a mesma conversa.

Mudou de ideia? **Reatribuir** passa uma sessão, com o histórico inteiro, pra outro parça. Se a sessão é a atual do parça, ele fecha o resumo e limpa primeiro, e a troca espera por isso.

```figure assign-replay
```

## Um projeto sem parças {#proposing-mates}

A primeira importação num projeto é a mais estranha: um monte de histórico e ninguém pra entregar. Quando um projeto não tem parça aberto e tem pelo menos cinco sessões com título, o ttyl faz **uma** chamada rápida. Ela lê o nome do projeto e os títulos das sessões mais novas, e responde com de um a três parças, cada um com um nome curto e uma função de três a oito palavras, batizado a partir de uma área a que essas sessões sempre voltam.

Cada um fica esperando como uma **oferta**. Você aceita ou recusa uma por uma. Nada começa sem você dizer, e uma resposta que não dá pra ler, um erro ou um prazo estourado só significam que não há ofertas; a importação conta por quê.

```figure offer-team
```

Um parça aceito começa sem nada pra fazer e com uma função. O backlog continua lá, esperando a primeira mensagem achar a sessão certa.

## Onde ainda deixa a desejar {#where-it-falls-short}

- **Trinta dias, cem conversas.** O histórico mais antigo fica onde está. São limites que a gente escolheu pra manter a importação rápida.
- **Retomar é exigente.** A retomada nativa precisa do mesmo agente, da mesma pasta e de uma transcrição quieta. Um parça no Claude também precisa estar no seu plano, pra alcançar a transcrição.
- **Uma sessão por vez.** Um parça tem uma sessão atual. As outras esperam na lista dele. É essa a parte que eu quero mudar.
- **Só macOS,** como o resto do ttyl.

## Pra onde isso vai {#where-this-goes}

São planos, não coisas que existem hoje.

As sessões já vivem numa tabela de verdade no banco do ttyl, com estados, runs, um backlog e um dono. O próximo passo é tratar essa tabela como a memória do projeto sobre o próprio trabalho: um parça rodando **várias sessões em paralelo** em vez de uma por vez, e um registro do que cada sessão tocou, pra você poder perguntar qual sessão mexeu num arquivo, ou o que está rodando numa branch.

Isso também obriga a repensar os worktrees, porque um checkout por parça deixa de fazer sentido quando o parça tem três sessões abertas. Esse é um trabalho à parte, e eu ainda estou explorando.

Se quiser testar a importação hoje, [baixe o ttyl](/#start) e abra um projeto em que você já trabalhou com outro agente. Próximo post: [como o roteador decide quem te escuta](/blog/the-router/).
