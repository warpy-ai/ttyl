---
title: Primeiros passos
description: Inicie um parça, fale com dois ao mesmo tempo, responda uma aprovação e deixe trabalho pra depois, em uns cinco minutos.
---

## Abra a barra {#open-the-bar}

Aperte [[⌥Space]] em qualquer app. A barra de entrada aparece embaixo, no centro da tela, acima do Dock, com o cursor nela. Aperte de novo (ou [[Esc]] com a barra vazia) pra esconder; uma pílula pequena fica acima do Dock.

## Inicie um parça {#start-a-mate}

Digite uma mensagem e aperte [[⏎]]. Sem ninguém chamado, um parça novo começa, abre uma janela acima da barra e responde ali.

```text
o que mudou nos últimos 10 commits de ~/code/api?
```

Depois da primeira resposta, o parça sugere um nome no cabeçalho ("me chama de `api-log`?"). Clique pra aceitar, ou dê o nome você: clique duas vezes no nome, digite `/rename api`, ou diga `seu nome é api`.

## Fale com o parça certo {#talk-to-the-right-mate}

```text
@api quais desses mexeram em auth?       chame um parça em qualquer lugar
api, roda os testes                      ou comece com o nome dele e uma vírgula
⌘2                                       ou troque pro parça 2
@all daily, por favor                    ou fale com todos os parças abertos
```

As fichas à esquerda da barra sempre mostram pra quem vai a próxima mensagem. Uma troca fica valendo até você mudar, e [[⌘N]] limpa ela pra próxima mensagem começar um parça novo.

## Responda uma aprovação {#answer-an-approval}

Quando um parça quer fazer algo que precisa de permissão (dar push numa branch, editar um arquivo fora da pasta dele, mandar dados pra internet), o ícone dele pulsa em âmbar e um cartão de aprovação aparece na janela.

```text
?  api quer rodar um comando
   Bash  git push origin fix/auth-tests
   [ Negar ⌘⌫ ]                    [ Permitir ⌘⏎ ]
```

[[⌘⏎]] permite, [[⌘⌫]] nega e deixa você dizer o que fazer no lugar. Um [[⏎]] simples nunca aprova nada. Veja [respondendo perguntas](/docs/answering-asks/).

## Mande trabalho pro segundo plano {#send-work-to-the-background}

[[⌘⏎]] com texto no campo manda sem abrir nada:

```text
scout, acha todos os TODO do repo e agrupa por dono   ⌘⏎
↗ #4 scout já está nessa no workspace 1 · ⌘4 abre
```

## Resolva o que precisa de você {#work-through-what-needs-you}

[[⌘0]] abre a [caixa de entrada](/docs/inbox/) acima da barra. [[↑]] [[↓]] passam pelos parças, o que você digita responde o destacado, [[⌘E]] marca como resolvido e [[⌘L]] deixa pra depois.

## Próximos passos {#next}

- Agrupe parças por projeto com [workspaces](/docs/workspaces/).
- Escolha modelo, esforço e modo de permissão por parça em [modelos e agentes](/docs/models-and-agents/).
- Adicione [plugins](/docs/plugins/) que todo parça pode usar, como você faria no Claude Code.
