---
title: Falando com os parças
description: Como a barra de entrada decide quem escuta uma mensagem, como @all e @workspace:N viram uma roda, e como os parças ganham nome.
---

## Quem recebe a mensagem {#who-gets-the-message}

O ttyl decide os destinos nesta ordem, e mostra o resultado como fichas antes de você apertar [[⏎]]:

1. **Menções**: `@research` em qualquer lugar do texto, `@3`, `@all` ou `@workspace:2`.
2. **Um nome no começo**: `research, …` ou `research: …` (ele ganha um sublinhado colorido enquanto você digita).
3. **O destino fixo**: quem você chamou por último.
4. **Ninguém**: um parça novo começa.

```text
oi @pam, como tá o aquecedor?   → pam, e a barra fica no pam
pam, olha o aquecedor           → pam
research, code: comparem notas  → research e code
@invoices rascunha a de março   → um parça novo chamado invoices
@invoices:2 …                   → um parça novo no workspace 2
@all daily, por favor           → todo parça aberto em todo workspace, numa roda
@workspace:2 rebase na main     → só os parças do workspace 2
@workspace:my-app status?       → o mesmo, pelo nome do workspace
```

| Teclas | Faz |
| --- | --- |
| [[⌘1]]–[[⌘9]] | Chama o parça 1–9 e abre a janela dele. |
| [[⌘N]] | Limpa o destino; a próxima mensagem começa um parça novo. |
| [[@]] | Abre o seletor: parças abertos, depois `all`, depois workspaces (digite `@w`, o nome de um workspace ou `@workspace:`), depois "parça novo chamado …". [[↑]] [[↓]] movem, [[⇥]] ou [[⏎]] escolhe. |
| [[⌫]] com o campo vazio | Tira a última ficha. |
| Clicar num ícone / [[⌘]]-clique | Chama um parça / monta um grupo. |

### Casos de borda {#edge-cases}

| Caso | Regra |
| --- | --- |
| Menção mais um destino fixo | A menção ganha e vira o novo destino fixo. `@all`, `@workspace:N` e parças novos não mexem nele. |
| `@workspace:N` sem ninguém dentro | Começa um parça novo no workspace N. |
| `@workspace:nome` que não bate com nenhum workspace | Fica como texto. Os nomes batem ignorando maiúsculas, com espaços virando traços ("My App" é `my-app`). |
| `@palavra` no meio da frase que não é ninguém | Fica como texto. Só uma menção desconhecida *no começo* inicia um parça. |
| Um nome no começo que também é palavra (`nota, comprar leite`) | Vai pro `nota`. Comece com um espaço ou `\nota,` pra mandar como está. |
| Um número cujo parça acabou de fechar | Fica reservado por 10 minutos, pra [[⌘3]] nunca cair num desconhecido. |
| Um destino fecha enquanto você digita | A ficha dele fica vermelha e o envio trava até você tirar ela. |

## Vários parças, uma mensagem {#many-mates-one-message}

Quando uma mensagem vai pra vários parças (`@all`, `@workspace:2`, `@2 @4` ou um grupo), cada um fica sabendo quem mais recebeu e responde só a sua parte, em umas três linhas. Um parça sem nada a acrescentar chama `pass` e fica quieto.

As respostas caem na **roda**, um painel só acima da barra: a mensagem original, depois uma linha por parça com as duas primeiras linhas da resposta, `trabalhando…` ou `passou`. Clique numa linha pra abrir a janela daquele parça na resposta completa. Uma notificação cobre o grupo: "3 responderam, 1 passou".

> [!TIP]
> [[⌘⏎]] numa mensagem `@all` ou `@workspace:N` manda sem abrir a roda. As respostas ainda aparecem na [caixa de entrada](/docs/inbox/).

## Nomes {#names}

Um parça novo só tem o número. Depois da primeira resposta ele sugere um nome uma vez (`me chama de invoices?` no cabeçalho); clique pra aceitar.

- Renomeie pelo menu do ícone, clicando duas vezes ou com o botão direito no nome no cabeçalho, com `/rename X`, ou mandando `seu nome é X` ou `se chama X`. Ele mantém o número, a conversa e as rotinas.
- Nomes têm de 1 a 16 caracteres: uma letra, depois letras, números ou traços. Únicos entre os parças abertos, ignorando maiúsculas.
- `all`, `new`, `everyone` e `mate` são reservados.
- Uma [rotina](/docs/routines/) é dona do nome do parça dela, então `morning-brief` é o mesmo parça todo dia.

## Quantos parças {#how-many-mates}

Até nove abertos ao mesmo tempo, numerados de `1` a `9` ([ajudantes](/docs/helpers/) não contam). Iniciar um décimo fecha o parça *resolvido* mais antigo, de preferência um sem janela aberta; só quando nenhum está resolvido o início é recusado.

Fechar um parça dá a ele um último turno pra salvar o que valer a pena lembrar ("Fechando: anotei 2 coisas"). Parças fechados ficam no grupo Resolvidos da caixa de entrada por 30 dias; reabrir um começa uma sessão nova com as últimas 20 mensagens como contexto.
