---
title: Caixa de entrada
description: Todo parça fica num de quatro grupos. ⌘0 abre eles acima da barra pra você resolver um por um, como num e-mail.
---

## Quatro grupos {#four-groups}

O ttyl organiza seus parças pra você. Os [ajudantes](/docs/helpers/) aparecem na linha do pai.

| Grupo | Quem fica nele |
| --- | --- |
| **Precisa de você** | Uma aprovação, pergunta, merge ou erro; uma resposta que você não viu; voltou de Depois; ou travado há 10 minutos. |
| **Trabalhando** | Rodando, ou travado há menos de 10 minutos. Os envios em segundo plano caem aqui. |
| **Depois** | Deixado pra depois com [[⌘L]]. As notificações dele esperam até chegar a hora, ou até ele responder, perguntar ou falhar. |
| **Resolvidos** | Parado com a última resposta lida, depois os parças fechados nos últimos 30 dias. |

Parças em Depois ganham uma meia-lua cor de areia no ícone. Ícones resolvidos ficam apagados até você passar o mouse ou chamar eles. Um parça resolvido há um dia fecha sozinho, a não ser que a janela dele esteja aberta.

![A pilha da caixa de entrada com os grupos Trabalhando, Depois e Resolvidos abertos](/shots/guide/inbox-groups.webp)

## Abra a pilha {#open-the-stack}

[[⌘0]] em qualquer janela do ttyl, a ficha `2 precisam de você ⌘0` à esquerda da barra, ou **Caixa de entrada** na paleta [[⌘K]]. A pilha abre logo acima da barra com *Precisa de você* aberto e os outros grupos dobrados numa linha.

Cada linha mostra o parça, o workspace dele e uma frase: a pergunta, o erro, ou a primeira linha da resposta. **A linha destacada é o destino da barra**, então o que você digita responde ela; aí ela vai pra Trabalhando e o destaque passa pra próxima linha.

![A pilha da caixa de entrada acima da barra com três parças em Precisa de você e a faixa de pergunta embaixo](/shots/guide/inbox-stack.webp)

## Resolva um por um {#work-through-it}

| Teclas | Faz |
| --- | --- |
| [[↑]] [[↓]] | Move o destaque, e o destino junto. |
| Digitar, depois [[⏎]] | Responde o parça destacado. |
| [[⌘O]] | Abre a janela dele e marca como lido. [[⏎]] com o campo vazio faz o mesmo, e reabre um parça fechado. |
| [[⌘⏎]] / [[⌘⌫]] / [[⌥1]]–[[⌥9]] | Permite, nega ou escolhe uma resposta, pela faixa de pergunta embaixo da pilha. |
| [[⌘E]] | Resolve: marca como lido e tira de Depois. |
| [[⌘L]] | Deixa pra depois. |
| [[⇥]] / [[⇧⇥]] | Próximo grupo com linhas, ou anterior. |
| [[Esc]] | Fecha a pilha. |

Clique numa linha pra destacar, clique duplo pra abrir, clique na linha de um grupo pra abrir ou dobrar. O histórico de prompts no [[↑]] espera a pilha fechar.

## Falo com você depois {#talk-to-you-later}

[[⌘L]] deixa um parça pra depois: **em 1 hora**, **hoje à noite** (oferecido antes das 17:00), **amanhã às 9:00**, ou **até mudar algo**. Escolha com [[1]]–[[4]], as setas e [[⏎]]. Um parça que já está em Depois também ganha **Voltar agora**.

- As notificações dele esperam. Uma aprovação ainda aparece no ícone, então nada fica empacado.
- Quando chega a hora, ou ele responde, pergunta ou falha, ele volta pra Precisa de você marcado `voltou`, com uma notificação.

![As opções de Depois: 1 hora, Hoje à noite, Amanhã 9:00, Quando mudar algo](/shots/guide/inbox-later.webp)

## A ilha {#the-island}

Com a barra escondida, passe o mouse na [pílula](/docs/desktop/#the-pill) quando algo precisa de você e uma ilha cresce acima dela: até cinco linhas de Precisa de você, depois `+N mais` e um resumo tipo `2 trabalhando · 1 pra depois · 1 resolvidos`. Clique numa linha pra abrir a barra naquele parça. Ela dobra quando o ponteiro sai, ou depois de 8 segundos sem movimento.

## Mande pro segundo plano {#send-to-the-background}

[[⏎]] manda e te mostra o parça. [[⌘⏎]] manda sem abrir nada, pra você disparar a próxima tarefa na hora.

| Destino | O que o [[⌘⏎]] faz |
| --- | --- |
| Nenhum, ou `@nome:N` | Inicia o parça sem mostrar, no workspace atual (ou no `N`). O ícone dele entra na fileira, rodando. |
| Um parça | Manda, e guarda a janela dele se estava aparecendo. |
| Um parça ocupado | Entra na fila atrás do turno dele. [[⌥⏎]] ainda redireciona. |
| `@all` | Manda sem abrir a roda. |

A barra esvazia e diz quem pegou:

```text
↗ #8 scout já está nessa no workspace 2 · ⌘8 abre
```

Quando o parça responde, ele vai pra Precisa de você e notifica como qualquer resposta.

> [!NOTE]
> Com o campo **vazio**, o [[⌘⏎]] permite uma aprovação pendente. Com texto no campo ele sempre manda, então terminar uma frase nunca aprova nada.

## Resolvido por um merge {#settled-by-a-merge}

Quando um parça vincula um pull request, uma ficha pra ele fica no cabeçalho da janela: verde enquanto aberto, cinza como rascunho, roxa depois do merge, vermelha se fechado. Quando o último aberto faz merge e o parça está parado, ele fica resolvido sozinho, com uma linha discreta na janela dizendo qual pull request resolveu. Sem notificação: trabalho terminado não precisa te cutucar.

![O cabeçalho de uma janela de parça com as fichas de pull request #76 e #71](/shots/guide/inbox-pr-chips.webp)
