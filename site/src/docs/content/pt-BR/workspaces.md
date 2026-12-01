---
title: Workspaces
description: Um workspace é um grupo de parças trabalhando na mesma coisa, com pasta própria, worktrees do git, variáveis de ambiente e uma nota que todo parça lê primeiro.
---

## Na barra de título {#in-the-title-bar}

Os workspaces são os seus projetos, quantos você quiser. Eles ficam na barra de título da janela, numerados a partir do `1`, numa cápsula tipo abas. O atual mostra os ícones dos parças em tamanho cheio; os outros mostram menores e apagados. Quando falta espaço na fileira, os ícones se dobram num `+N`, e um parça escondido que precisa de você deixa o `+N` do workspace dele em âmbar. Com mais workspaces do que cabem, o resto se dobra num `…` (em âmbar quando um deles precisa de você), e o [[⌘K]] acha qualquer workspace pelo número ou pelo nome.

![A fileira de workspaces na barra de título, com uma etiqueta embaixo ao passar o mouse: #2 code, rodando, analisando](/shots/guide/workspaces-row.webp)

Os parças novos começam no workspace em que você está: o último que você escolheu, ou o do parça com quem você está falando. `@nome:2` inicia um parça no workspace 2.

Pra falar com um workspace inteiro, comece com `@workspace:2` (ou o nome do workspace, `@workspace:my-app`): todo parça dele recebe a mensagem e as respostas se juntam na roda, do mesmo jeito que o `@all` faz pra todos os workspaces. Sem ninguém nele ainda, a mensagem inicia um parça ali.

## Trocar de workspace {#switch-workspace}

Clique no nome de um workspace: as sessões dos parças dele abrem e se organizam, e todas as outras se guardam. Os outros parças seguem trabalhando.

```text
/workspace 2              troca pro workspace 2
/workspace settings 2     abre os ajustes dele
```

![O workspace 2 aberto: as sessões dos parças dele ocupam a janela acima da barra](/shots/guide/workspace-switch.webp)

## Mova parças de lugar {#move-mates-around}

Clique com o botão direito no ícone de um parça na barra de título e escolha **Mover pro workspace**: qualquer outro workspace, ou um novo. Mover um parça pra um workspace com outra pasta, outros repositórios ou outras variáveis reinicia ele lá, com a conversa recente.

![O menu de clique direito de um parça: Renomear, Minimizar, Mover pro workspace, Workspace novo, Arquivar parça](/shots/guide/workspace-move-menu.webp)

## Crie um workspace {#create-a-workspace}

Digite `/workspace create [nome]`, ou use o `+` nos ajustes de workspace. O formulário abre na janela, acima da barra.

| Campo | O que faz |
| --- | --- |
| **Nome** | Aparece nas dicas e no menu Mover. |
| **Pasta** | Onde os parças dele rodam. Digite um caminho ou **Escolher…**; o ttyl confere se existe, se é um checkout git e quais arquivos `.env` ela tem. |
| **Repositórios git** | Escolha o repositório desta pasta, seus [repositórios do GitHub](/docs/github/), ou adicione um repositório local. Digite pra filtrar, [[↑]] [[↓]] e [[⏎]] pra escolher. |
| **Ambiente** | Linhas de `KEY` / valor. |
| **Contexto** | Markdown que todo parça daqui lê antes de qualquer coisa. |

[[⌘⏎]] cria e troca pra ele. O ttyl escolhe o número, nunca um que já foi de um workspace removido. [[Esc]] cancela.

![O formulário de workspace novo: nome, pasta, a lista de repositórios, ambiente e contexto](/shots/guide/new-workspace.webp)

### Repositórios viram worktrees {#repositories-become-worktrees}

Cada parça ganha **a própria worktree do git** de cada repositório do workspace, então os parças nunca pisam no trabalho uns dos outros nem no seu checkout. Worktrees limpas são removidas quando o parça é arquivado.

### Traga o seu .env {#bring-your-env}

Quando a pasta tem arquivos `.env`, **Importar .env** lê um (um menu quando tem vários; `.env` primeiro, exemplos por último). `export`, aspas e comentários são entendidos; uma chave que já existe pega o valor novo. Colar linhas `KEY=value` num campo de nome divide elas em linhas. Os valores ficam escondidos como bolinhas até você clicar no olho.

```sh title=".env"
export DATABASE_URL="postgres://localhost/app"
STRIPE_KEY=sk_test_...   # comentários tudo bem
```

![Três variáveis importadas do .env, mostradas como bolinhas](/shots/guide/new-workspace-env.webp)

## Ajustes do workspace {#workspace-settings}

Clique com o botão direito no nome de um workspace, ou em **Workspaces…** no menu da barra de menus. Os ajustes abrem na folha de Ajustes, com uma aba por workspace e os mesmos campos do formulário.

- **Pasta** vazia: cada parça trabalha na própria pasta.
- Os valores de **Ambiente** são só de escrita: um salvo aparece como bolinhas, digitar substitui, `×` remove. Eles ficam em `<data>/workspaces/<n>.env` com modo `0600`, nunca no banco de dados.
- **Remover** move os parças do workspace pro workspace 1. O workspace 1 sempre existe.
- **Limpeza** mostra o que o ttyl arrumou por último. Uma vez por dia ele remove as worktrees que parças arquivados deixaram (os checkouts de submódulos vão junto) e apaga as branches que eles criaram quando todo commit nelas já foi enviado. Qualquer coisa com trabalho sem commit ou sem push fica guardada e listada aqui. **Limpar agora** roda na hora. Parças na lista nunca são tocados.

![Os ajustes do workspace na folha de Ajustes](/shots/guide/workspace-settings.webp)

## Um time de código por workspace {#a-coding-team-per-workspace}

A seção **Time de código** nos ajustes de um workspace monta o [pm, o eng e o review](/docs/coding-team/) ali. Eles trabalham nos repositórios do workspace, aparecem na barra de título com os outros parças dele, e mantêm as execuções e a triagem dos dias úteis nesse workspace. Outro workspace pode ter um time só dele.

## O que salvar faz {#what-saving-does}

Uma pasta, um repositório ou uma variável nova precisa de uma sessão nova, então o ttyl reinicia os parças onde dá pra fazer isso com segurança:

- Parças parados reiniciam na hora, guardando as últimas 20 mensagens.
- Parças ocupados terminam o que estão fazendo e pegam a mudança no próximo reinício. O painel diz quais.
- Uma nota de **contexto** nova chega em todo parça sem reiniciar.

> [!WARNING]
> Variáveis que começam com `TTYL_`, `ANTHROPIC_` ou `CLAUDE_`, e `HOME`, `PATH`, `USER` e `SHELL`, são recusadas, pra um workspace não poder mudar como os parças fazem login no Claude. Os nomes precisam ser `UPPER_SNAKE`.

## Pela API {#from-the-api}

Workspaces são linhas comuns no ttyld. Pelo socket dele:

```http
GET    /v1/workspaces          todo workspace com parças ou ajustes
GET    /v1/workspaces/2
PUT    /v1/workspaces/2        {"name","dir","repos","env","context"}
DELETE /v1/workspaces/2        move os parças dele pro 1
PATCH  /v1/mates/:id           {"workspace": 2}
```
