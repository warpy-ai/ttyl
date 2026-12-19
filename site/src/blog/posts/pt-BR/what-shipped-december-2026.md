---
title: O que saiu em dezembro de 2026
description: O mapa da galera e suas visões, as lanes, o painel do roteador, a pontuação de execuções, os hosts e as builds de Windows e Linux: o que mudou no ttyl de 1 a 19 de dezembro, em português claro.
date: 2026-12-19
author: Lucas Oliveira
---

O ttyl lançou 29 betas entre 1 e 19 de dezembro. A mais recente é a `0.1.3-beta.6`. Aqui está o que mudou pra você, agrupado pelo que você vai notar. Tudo isso está no app hoje; as notas de cada versão têm a lista completa.

## Um mapa da galera {#crew-map}

Um time de código são três parças, pm, eng e review, que levam uma issue até o pull request. Neste mês o ttyl ganhou um **mapa da galera** por trás disso: um mapa que nomeia as etapas, o papel que cuida de cada uma e pra onde o trabalho vai depois.

- A **aba Crew** mostra isso de quatro jeitos: um **Grafo** das etapas com a contagem de execuções ao vivo, um **Stream** do que está acontecendo, um **Feed** de cada parça e uma visão de **Lanes** com as execuções em andamento.
- Uma **visão completa** abre o detalhe de uma execução, e **Configurações › Workspaces › Mapa da galera** edita o mapa.
- O trabalho espera em **filas por etapa** com prioridade, e a reivindicação de uma tarefa tem **prazo (lease)**, então dois parças não pegam a mesma.
- O Crew agora vem ligado por padrão. A chave continua nas Configurações.

## O painel do roteador {#router}

Escreva num projeto sem citar um parça e o roteador escolhe quem ouve você. Neste mês ele ganhou painel e chat próprios.

- Um **chat do roteador** por workspace, aberto por padrão com o Crew ligado. Se você fechar, ele continua fechado.
- **Chips de conversa e uma faixa** no painel de cada parça, e um **limite de idas e vindas** pra mensagem não ficar quicando pra sempre.
- Anexos funcionam no chat do roteador.

Como ele decide está em [como o roteador decide quem ouve você](/blog/the-router/).

## Pontuação {#scoring}

As execuções terminadas agora são **pontuadas**, e os resultados aparecem na visão Crew. A pontuação usa uma **régua por etapa, parça ou execução**, então o review é julgado pelo trabalho de review.

## Hosts {#hosts}

Os parças agora podem rodar em mais de uma das suas máquinas e aparecer numa barra de entrada só, numa caixa de entrada só e num celular só. Um parça pode ir pra outro host. Hosts são suas próprias máquinas, na sua própria conta do Tailscale. Veja [hosts](/docs/hosts/).

## Windows e Linux {#windows-linux}

As builds de cada versão agora incluem:

- um instalador de **Windows**, `x64` e `arm64`, e um zip da CLI;
- no **Linux**, um `.deb`, um `AppImage` e um pacote do Arch, além de tarballs da CLI, e o ttyld pode rodar como serviço de usuário do systemd.

Elas estão em beta, que nem o app de Mac, e os instaladores ainda não são assinados. Baixe em [ttyl.sh/download](/pt-BR/download/).

## Mais quieto e mais rápido {#quieter-and-faster}

- Um **visual quieto**: painéis chapados, uma coluna só, status embutido no turno em andamento.
- Uma **repaginada do desktop**, com as configurações numa janela própria.
- Parças parados **dormem** depois de cinco minutos e acordam na sua próxima mensagem; um limite baseado em memória decide quantos rodam ao mesmo tempo.
- Sessões do Cursor e do Grok Build podem ser **importadas**.

## O que vem aí {#whats-next}

Estamos consertando e lapidando pro lançamento de janeiro. O app de iPhone ainda não saiu. Conta pra gente o que está estranho [numa issue](https://github.com/warpy-ai/ttyl/issues).

[Baixe o ttyl](/pt-BR/download/).
