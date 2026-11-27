---
title: Respondendo perguntas
description: Aprovações, perguntas e cartões de merge, como eles vão escalando, e como responder cada um pelo teclado.
---

Um parça precisa de você de três jeitos:

- **Uma aprovação**: o Claude Code quer rodar uma ferramenta que precisa de permissão.
- **Uma pergunta**: o parça preferiu perguntar antes de seguir, muitas vezes com respostas sugeridas.
- **Um merge**: um pull request revisado está pronto (veja [time de código](/docs/coding-team/)).

Os três deixam o parça perguntando e colocam ele no grupo *Precisa de você* da caixa de entrada.

## Como escala {#how-it-escalates}

O sinal só vai até onde precisa, e nunca rouba o foco:

1. O ícone ganha um selo `?` âmbar e um anel pulsando; o contador no ícone da barra de menus sobe.
2. Se a janela está aberta, o cartão aparece no rodapé dela. Uma janela minimizada continua minimizada.
3. Se a janela não está visível, aparece uma notificação.
4. Depois de 5 minutos sem resposta, um lembrete. Aí fica quieto; o selo continua.

## O cartão de aprovação {#the-approval-card}

```text
┌───────────────────────────────────────────────────┐
│ ?  research quer rodar um comando                 │
│    Bash  git push origin feat/receipts            │
│    Dar push na branch de recibos pra abrir um PR. │
│                                        [detalhes] │
│    [ Negar  ⌘⌫ ]               [ Permitir  ⌘⏎ ]   │
└───────────────────────────────────────────────────┘
```

- A primeira linha é escrita pelo ttyl a partir da categoria da ferramenta ("quer rodar um comando", "quer editar um arquivo fora do workspace", "quer mandar dados pra internet"), **nunca a partir do texto do modelo**.
- A segunda linha é a ferramenta e os argumentos dela, em texto puro. **Detalhes** mostra a entrada completa; nada ali é link nem Markdown renderizado.
- A terceira linha, se tiver, é o motivo do próprio parça, marcado como palavras dele.
- Depois de **Negar**, a barra chama o parça com "Diga pro research o que fazer no lugar…".
- Perfis podem exigir Touch ID pra **Permitir**.

## A faixa de pergunta {#the-ask-strip}

Quando a barra chama um parça que está esperando por você, uma faixa acima da barra mostra essa coisa, a mais urgente primeiro: uma aprovação, depois um merge, depois as respostas sugeridas da última pergunta dele.

![A faixa de pergunta acima da barra de entrada: inbox quer usar Bash, com ⌘⌫ Negar e ⌘⏎ Permitir](/shots/guide/ask-strip.webp)

## Teclas {#keys}

| Teclas | Onde | Faz |
| --- | --- | --- |
| [[⌥1]]–[[⌥9]] | Barra ou janela | Escolhe aquela resposta sugerida. Numa janela, [[1]]–[[9]] sozinhos também funcionam. |
| [[⌘⏎]] | Barra (campo vazio) ou janela | Permite, ou faz merge. |
| [[⌘⌫]] | Barra (campo vazio) ou janela | Nega e diz o que fazer no lugar, ou devolve o merge. |

> [!IMPORTANT]
> Um [[⏎]] simples nunca aprova nada, e na barra o [[⌘⏎]] e o [[⌘⌫]] só respondem com o campo **vazio**. Com texto nele, o [[⌘⏎]] manda o texto pro segundo plano e o [[⌘⌫]] funciona como sempre.

## Perguntas {#questions}

Uma pergunta é uma mensagem comum com até três respostas sugeridas como fichas. Clique numa (ou aperte o número dela) pra mandar. Se o parça tem uma resposta padrão, uma ficha com timer avisa: "Vou de A em 10 min se você não disser nada".

## O cartão de merge {#the-merge-card}

```text
┌───────────────────────────────────────────────────┐
│ ⑂  #3 review pede pra você fazer merge            │
│    warpy-ai/ttyl#57 ↗                             │
│    Exportar CSV na página de relatórios. CI verde.│
│    [ Ainda não ]             [ Squash and merge ] │
└───────────────────────────────────────────────────┘
```

**Squash and merge** vira `Fazendo merge…`, depois `✓ Merge feito warpy-ai/ttyl#57 a41c09e`. **Ainda não** pergunta "O que deveria mudar?" e a nota volta pro parça. Se o GitHub recusar (um check obrigatório falhando, por exemplo), o cartão fica com o motivo e dá pra tentar de novo.

Quando um parça num [workspace com vários repos](/docs/workspaces/) abriu pull requests em vários repositórios a partir de uma branch, o cartão lista todos com um ponto verde ou vermelho em cada e faz o merge deles juntos. Se só alguns estão verdes, você escolhe: **Fazer merge dos verdes agora**, **Esperar todos ficarem verdes** (o ttyl faz o merge de todos assim que o último fica verde) ou **Fazer merge de todos mesmo assim**.

## De outros lugares {#from-elsewhere}

- A CLI: `ttyl approvals`, `ttyl allow <id>`, `ttyl deny <id>`, `ttyl team merge <id>`. Veja [CLI](/docs/cli/).
- Um [celular](/docs/phone/) pareado pode responder aprovações, perguntas e cartões de merge.
- Um [cliente MCP](/docs/mcp-server/) só responde aprovações se você iniciar ele com `--allow-approvals`. Merges, nunca.
