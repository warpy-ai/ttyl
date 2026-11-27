---
title: Time de código
description: Três parças, pm, eng e review, levam uma issue até um pull request com merge. Você só encosta no merge.
---

```text
você: @pm pega a LIN-42
  │
  ▼
 pm ── lê a issue e o código, escreve uma spec ──handoff──▶ eng
                                                            │
     worktree própria, branch, menor mudança, testes, PR ◀──┘
                                                            │
 review ◀────────────────────────handoff────────────────────┘
  │  lê o diff, roda os testes, confere o CI
  ├── precisa mudar ──▶ eng (mesma branch)
  └── request_merge ──▶ cartão de merge ──você: Squash and merge──▶ merge feito
                                                   pm fecha a issue
```

## Configure {#set-it-up}

Em **Ajustes › Time**, ou:

```sh
ttyl team setup ~/code/my-app
ttyl team                      # o que cada papel ainda precisa
```

Isso instala os [perfis](/docs/profiles/) `pm`, `eng` e `review` pra aquele checkout, e adiciona uma rotina de triagem **pausada** em dias úteis às 09:00 pro pm. Rodar de novo só atualiza o repositório. Depois conecte o que cada papel precisa nas [integrações](/docs/integrations/):

| Papel | Precisa |
| --- | --- |
| pm | Linear e GitHub |
| eng | GitHub |
| review | GitHub |

## Rode {#run-it}

```text
@pm pega a LIN-42
```

`@pm` sem nenhum pm aberto inicia o pm no próprio perfil. Dali em diante, os parças passam o trabalho adiante com `handoff`; você só assiste.

| Papel | Faz | Nunca |
| --- | --- | --- |
| **pm** | Lê a issue e o código, escreve uma spec (objetivo, critérios de aceite, onde, fora do escopo, como verificar), comenta ela na issue e passa pro eng. Fecha a issue com uma daily quando o PR faz merge. | Edita código, faz commit ou push. |
| **eng** | Cria a branch na própria worktree, faz a menor mudança que cumpre a spec, roda os checks do repo, abre o PR e passa pro review. Corrige os pontos do review na mesma branch. | Abre um segundo PR pra mesma issue, faz force-push, faz merge. |
| **review** | Lê o diff e o CI, roda os testes na branch, devolve mudanças específicas pro eng, ou pede pra você fazer o merge quando o CI fica verde. | Edita, faz push ou merge. |

## Handoffs {#handoffs}

- Um handoff chega na janela de quem recebe marcado `de #1 pm` e deixa uma nota `Passado pro #2 eng: …` na janela de quem mandou. Nada passa entre parças sem você poder ler.
- Uma execução começa com você (ou com uma rotina). Cada handoff continua ela.
- **Um handoff é uma tarefa, não a sua aprovação.** Pushes, PRs e atualizações de issue ainda mostram cartões de aprovação.
- Nada de pingue-pongue: depois de duas rodadas sobre a mesma coisa entre os mesmos dois parças, o parça pergunta pra você. O ttyld para uma execução depois de **12 handoffs**, e um parça depois de **30 por hora**.

## Merge {#merging}

Só o ttyl faz merge, e só quando você manda. O review chama `request_merge`; um [cartão de merge](/docs/answering-asks/#the-merge-card) aparece na janela dele e na roda. **Squash and merge** faz o merge pelo GitHub com o login do perfil; **Ainda não** devolve a sua nota. Todo papel tem a ferramenta de merge do GitHub e o force-push negados.

```sh
ttyl team merges               # pedidos de merge esperando você
ttyl team merge <id>
ttyl team decline <id> faltam testes pro estado vazio
ttyl team runs                 # quem passou o quê pra quem
```

## A daily {#the-stand-up}

A roda vira também a daily do time: um cabeçalho com a tarefa ("Time · LIN-42: exportar CSV"), uma linha por handoff (`pm pro eng · 30 min`), o cartão de merge e um rodapé (`2 handoffs · em andamento`, `esperando seu merge` ou `entregue`). **Daily do time** no menu da barra de menus abre ela quando quiser. A aba Time mostra um gráfico de atividade com handoffs e merges por dia, a partir dos registros do próprio ttyl.
