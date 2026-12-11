---
title: Como o roteador decide quem te escuta
description: O que acontece quando você escreve num projeto sem dizer o parça: as regras fixas, a chamada rápida, as cinco respostas possíveis, como falha e como desfazer.
date: 2026-12-08
author: Lucas Oliveira
---

Eu não quero ter que lembrar qual parça estava mexendo em quê. Quero escrever no projeto, "a barra ainda volta pro lugar quando arrasto pra segunda tela", e a mensagem chegar em quem vem trabalhando na barra.

Só que um roteador que erra é pior do que nenhum. Então este post conta como o nosso funciona, como ele falha e o que você pode fazer quando ele erra.

## Regras primeiro {#rules-first}

A maioria das mensagens não precisa de modelo. Quando você manda uma mensagem pra um projeto, o ttyl confere um punhado de regras fixas, em ordem:

1. Você **@mencionou** um parça, ou citou o nome de um no meio da frase.
2. A mensagem **começa com um nome**: `eng, roda os testes de novo`.
3. A barra tem um **alvo fixo**, o parça com quem você falou por último.
4. O projeto tem **só um parça** aberto. É ele que te escuta.

Um projeto sem parça aberto começa um. Tudo isso é de graça e instantâneo. Só a mensagem que nenhuma regra soube colocar vai pro roteador.

## Uma chamada rápida {#the-call}

O roteador é uma chamada curta a um agente, montada como um formulário de quatro partes:

- **O elenco.** Todos os parças do projeto, com a função e as sessões de cada um: a atual primeiro, depois as anteriores, cada uma com título e resultado.
- **Os acertos da busca.** Uma busca por palavras-chave em toda a memória dos parças e em todas as sessões do projeto, do melhor acerto pro pior. É busca por palavras de propósito: quando testamos, nada mostrou que embeddings fariam melhor, e ela não precisa baixar modelo.
- **Sessões do backlog** que a busca achou pra essa mensagem, se houver, pra mensagem poder continuar um trabalho importado.
- **A mensagem**, cortada em 2.000 caracteres.

O prompt inteiro tem teto de 8 KB. Quando passa, saem primeiro as sessões do backlog mais fracas, depois as sessões mais antigas, depois os acertos mais fracos da busca.

A resposta é um objeto JSON, lido uma vez. Pode ser uma de cinco coisas:

```figure router-flow
```

Quem faz a chamada é escolha sua. No **Auto**, o ttyl usa o modelo mais rápido do Claude quando o Claude está instalado; senão, outro agente instalado cujas chamadas rápidas não deixam histórico nas suas sessões; senão, o agente do líder do projeto. A gente mediu dez chamadas a frio de cada: o Claude no Haiku respondeu em 2,5 segundos na mediana e 4,0 na mais lenta, o Antigravity em 7,6 e 8,7. O roteador espera no máximo 10 segundos.

## O que os dados disseram {#what-the-data-said}

Antes de construir, eu medi como é o roteamento no meu próprio histórico do Claude Code: 2.870 prompts em 395 conversas, em 28 projetos. Dentro do projeto, cada prompt foi parar em:

| Onde o prompt foi parar | Parcela |
| --- | ---: |
| Na mesma conversa do prompt anterior | 70,4% |
| Numa conversa nova | 13,8% |
| Numa conversa paralela, ativa nas últimas 6 horas | 13,5% |
| Numa conversa mais antiga, retomada | 2,4% |

Por isso o prompt manda o roteador **manter a sessão atual**, a menos que a mensagem pertença a uma sessão anterior listada, ou seja trabalho novo. Na maior parte do tempo, a resposta certa é "a mesma".

Os outros 30% são onde o roteamento fica difícil: trabalho novo, uma conversa paralela, uma mais antiga. Num prompt que foi pra uma conversa paralela ou retomada, escolher no sacode acertaria uns 5% das vezes. Buscar nos prompts anteriores de cada conversa acertou 28%. É melhor, e não é bom o bastante pra dispensar o modelo. É o histórico de uma pessoa só, e um substituto pras rotas do próprio ttyl. Eu não medi se a chamada ao modelo ganha das regras; o ttyl guarda toda rota pra gente poder medir.

## Quando erra {#when-its-wrong}

Toda rota fica guardada: a regra que a colocou, a decisão do roteador, o motivo, quanto a chamada demorou e qual agente e modelo fizeram. Uma rota fica `deciding`, depois `delivered`.

- **Desfazer** pega a mensagem de volta, desde que o parça não tenha respondido. Depois que respondeu, desfazer é recusado: a resposta já existe.
- **Reatribuir** passa a mensagem pra outro parça. Se o roteador tinha pegado uma sessão do backlog pra ela, essa sessão vai junto. Já o desfazer devolve a sessão pro backlog.
- **Falha** nunca perde a mensagem. Uma resposta que não é JSON, um parça ou uma sessão que não existe, um erro, um prazo estourado: a mensagem vai pro parça que você mandou mensagem por último nesse projeto, ou pro **líder** se você ainda não mandou mensagem pra nenhum, com o motivo ao lado.

O líder é o parça que você escolheu, ou o primeiro parça do projeto.

## Propondo um parça {#proposing-a-mate}

A quinta resposta é a mais interessante: `new_mate`, com nome e função. O prompt só permite quando a função ou a memória de nenhum parça cobre a mensagem.

Aí a mensagem **espera**, sem parça. Você pode aceitar, e o parça novo começa com a mensagem. Pode dar a mensagem pra um parça que já existe, ou devolver. Nada começa sem você.

Os parças também podem disparar isso: quando um parça passa trabalho pra um nome que ninguém tem, a passagem fica esperando como uma proposta desse parça.

## Onde ainda deixa a desejar {#where-it-falls-short}

- **A gente não provou que ganha das regras.** Os dados acima dizem que os casos fáceis são fáceis. Como o modelo vai nos 30% difíceis é pra isso que as rotas guardadas servem.
- **Ele ainda não aprende com as suas correções.** Desfazer e reatribuir ficam salvos, mas nada volta pra ele.
- **Ele roteia pra um parça, não pra um espaço.** Hoje um parça roda uma sessão por vez.

## Pra onde isso vai {#where-this-goes}

Planos, não funcionalidades. Duas coisas mudariam o que o roteador faz. Quando um parça puder rodar **várias sessões ao mesmo tempo**, a pergunta vira "qual parça, e qual das sessões dele em andamento", e o roteador deveria responder as duas. E se o banco registrar o que cada sessão tocou, o roteador pode usar mais que títulos: "essa mensagem fala de `Bar.tsx`, e essas duas sessões mexeram nele."

A primeira parte está no [post sobre sessões](/blog/your-old-sessions/). Se você testar o roteador, conta pra gente quais rotas você desfaz. Essas são as que a gente mais quer ver.
