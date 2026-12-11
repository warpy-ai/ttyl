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
| Um número cujo parça acabou de ser arquivado | Fica reservado por 10 minutos, pra [[⌘3]] nunca cair num desconhecido. |
| Um destino é arquivado enquanto você digita | A ficha dele fica vermelha e o envio trava até você tirar ela. |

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

Quantos você quiser. Um parça fica na lista, com o número dele, até você arquivar. Números acima de `9` também funcionam: [[⌘1]]–[[⌘9]] chegam de `1` a `9`, e os maiores vão pelo nome, [[⌘K]] ou `@nome`.

O limite é de sessões rodando: quantas a memória livre do seu Mac comporta, uns 300 MB cada, no mínimo três e no máximo 32 ([ajudantes](/docs/helpers/) não contam). Enquanto o macOS aponta pressão de memória, não começam mais do que as que já rodam, fora essas três. Com pressão crítica, nem essas começam. Quando um parça precisa iniciar ou acordar no limite, o que está parado há mais tempo resolve a sessão dele e vai dormir. Ele mantém o número e o lugar, e sua próxima mensagem acorda ele na mesma sessão. Se nenhum está parado, um parça novo abre dormindo, e a mensagem pra um parça dormindo espera a vez: o status diz por quê (`memory is tight; 2 mates finishing first`), e ele acorda quando um dos que rodam terminar.

Com pressão de memória, o ttyl também põe parças parados pra dormir, primeiro o que você usou há mais tempo, mesmo que tenha sido há um minuto. Ele põe um de cada vez e mantém carregados os três que você usou por último. Com pressão crítica, põe dois de cada vez, inclusive esses três. Ele para quando a pressão baixa. Um parça com um pedido, uma mensagem ou um comando em segundo plano esperando nunca vai dormir. Com pressão, abrir a caixa de um parça dormindo não acorda ele. Sua mensagem acorda ele quando houver espaço, e até lá o status dele diz `memory is under pressure`.

Um parça parado há um dia resolve do mesmo jeito. A sessão dele vai pro [grupo Resolvidos](/docs/inbox/), e o parça dorme até você escrever pra ele.

Arquivar um parça ([[⌘⇧W]]) tira ele da lista. Antes ele salva o que valer a pena lembrar, e as sessões dele ficam guardadas. Parças arquivados ficam no grupo Resolvidos por 30 dias; reabrir um começa uma sessão nova com as últimas 20 mensagens como contexto.
