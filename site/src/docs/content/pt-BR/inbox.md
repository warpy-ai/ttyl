---
title: Caixa de entrada
description: Todo parça fica num de quatro grupos. ⌘B mostra eles numa coluna à esquerda.
---

## Quatro grupos {#four-groups}

O ttyl organiza seus parças pra você. Os [ajudantes](/docs/helpers/) aparecem na linha do pai.

| Grupo | Quem fica nele |
| --- | --- |
| **Precisa de você** | Uma aprovação, pergunta, merge ou erro; uma resposta que você não viu; voltou de Depois; ou travado há 10 minutos. |
| **Trabalhando** | Rodando, ou travado há menos de 10 minutos. Os envios em segundo plano caem aqui. |
| **Depois** | Deixado pra depois com [[⌘L]]. As notificações dele esperam até chegar a hora, ou até ele responder, perguntar ou falhar. |
| **Resolvidos** | Parado com a última resposta lida, depois as sessões resolvidas (mais novas primeiro), depois os parças arquivados nos últimos 30 dias. |

Parças em Depois ganham uma meia-lua cor de areia no ícone. Ícones resolvidos ficam apagados até você passar o mouse ou chamar eles. Um parça resolvido há um dia resolve a sessão e dorme; ele fica na lista, e sua próxima mensagem acorda ele nessa sessão.

## A coluna da Caixa de entrada {#the-inbox-column}

[[⌘B]], ou o botão de barra lateral na barra de título, mostra a Caixa de entrada como uma coluna à esquerda da janela: os parças de todos os workspaces, nos quatro grupos. Clique num pra abrir a sessão dele. As sessões abrem espaço enquanto ela aparece; [[⌘B]] de novo esconde. Ela começa fechada.

![A coluna da Caixa de entrada à esquerda da janela: Precisa de você, Trabalhando, Depois e Resolvidos, ao lado de três sessões de parças](/shots/guide/inbox-groups.webp)

## Falo com você depois {#talk-to-you-later}

[[⌘L]] deixa um parça pra depois: **em 1 hora**, **hoje à noite** (oferecido antes das 17:00), **amanhã às 9:00**, ou **até mudar algo**. Escolha com [[1]]–[[4]], as setas e [[⏎]]. Um parça que já está em Depois também ganha **Voltar agora**.

- As notificações dele esperam. Uma aprovação ainda aparece no ícone, então nada fica empacado.
- Quando chega a hora, ou ele responde, pergunta ou falha, ele volta pra Precisa de você marcado `voltou`, com uma notificação.

![As opções de Depois: 1 hora, Hoje à noite, Amanhã 9:00, Quando mudar algo](/shots/guide/inbox-later.webp)

## Mande pro segundo plano {#send-to-the-background}

[[⏎]] manda e te mostra o parça. [[⌘⏎]] manda sem abrir nada, pra você disparar a próxima tarefa na hora.

| Destino | O que o [[⌘⏎]] faz |
| --- | --- |
| Nenhum, ou `@nome:N` | Inicia o parça sem mostrar, no workspace atual (ou no `N`). O ícone dele entra na fileira, rodando. |
| Um parça | Manda, e guarda a sessão dele se estava aparecendo. |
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

Quando um parça vincula um pull request, uma ficha pra ele fica no cabeçalho da sessão: verde enquanto aberto, cinza como rascunho, roxa depois do merge, vermelha se fechado. Quando o último aberto faz merge e o parça está parado, ele fica resolvido sozinho, com uma linha discreta na conversa dizendo qual pull request resolveu. Sem notificação: trabalho terminado não precisa te cutucar.

![O cabeçalho de uma sessão de parça com as fichas de pull request #76 e #71](/shots/guide/inbox-pr-chips.webp)
