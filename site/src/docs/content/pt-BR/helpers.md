---
title: Ajudantes e subagentes
description: Um parça pode dividir o trabalho em ajudantes e subagentes. Acompanhe cada um num painel lateral grudado na janela dele, e converse com ele ali.
---

Um parça pode chamar dois tipos de ajuda:

| Tipo | O que é |
| --- | --- |
| **Ajudante** | Um parça completo iniciado pra uma parte do trabalho de outro parça. Sessão própria, qualquer modelo ou agente, e uma entrada onde você fala direto com ele. |
| **Agente rápido** | Um dos subagentes do próprio Claude Code (a ferramenta Agent), incluindo os que os plugins definem. O ttyl acompanha ele pra você poder ver. |

## Fichas na janela {#chips-in-the-box}

Tudo que um parça repassou aparece como uma ficha no rodapé da janela dele, com um ponto de status.

- Os **ajudantes** vêm primeiro: borda sólida e a marca do agente. O ponto pulsa enquanto trabalha, fica âmbar quando precisa de um sim, vermelho num problema, verde quando parado. O `×` fecha o ajudante.
- **Agentes rápidos**: um ponto cinza pulsa enquanto ele roda; verde é pronto, vermelho é falha. Os terminados ficam por dez minutos, no máximo quatro fichas, depois `+N`.

## O painel lateral {#the-side-panel}

Clique numa ficha e um painel cresce da borda direita da janela. Ele faz parte da mesma janela, sem espaço entre os dois; as outras janelas abrem lugar.

![Uma janela de parça com um painel lateral à direita mostrando o prompt e a transcrição de um subagente](/shots/guide/helpers-panel.webp)

| Entrada | Faz |
| --- | --- |
| [[⌘]]] | Abre o painel, ou vai pra próxima aba. |
| [[⌘[]] | Fecha ele. O espaço volta pras outras janelas. |
| Arrastar a linha fina | Redimensiona janela e painel um contra o outro (painel a partir de 260 pt, conversa nunca abaixo de 320 pt). Clique duplo volta pra 360 pt. A largura fica lembrada. |
| [[←]] [[→]] na linha fina | Ajusta aos pouquinhos; com [[⇧]], em passos maiores. |
| `■` | Para aquele subagente. |

Cada subagente é uma aba: o que pediram pra ele, a transcrição e as chamadas de ferramenta, um resumo ao vivo enquanto ele roda, e o relatório no fim. Digite `#10` numa mensagem pro parça, ou clique nele numa resposta, pra pular pra aba daquele ajudante.

> [!NOTE]
> O Claude Code não aceita mensagens direto num agente rápido, então as notas que você digita ali passam pelo parça (`via #1 research`), que repassa.

## Inicie um ajudante {#start-a-helper}

```text
/helper escreve um teste que falha pro bug da bandeja    no modelo do parça
/helper codex arruma o build                             no Codex
/helper sonnet resume as issues abertas                  no Sonnet
```

Digite com um parça chamado. Os parças também podem iniciar ajudantes sozinhos (`start_helper`), e uma chamada Agent em segundo plano num parça Claude (`run_in_background: true`, que plugins como o fanout e o panel do huddle usam) vira um ajudante que você pode redirecionar.

- Um ajudante herda o perfil, o workspace, o esforço e as permissões do pai.
- A primeira mensagem dele é a tarefa, mostrada como `de #1 research`. Cada resposta também chega no pai.
- A aba dele tem a conversa, o cartão de aprovação (a aba abre sozinha quando chega um) e uma entrada **direta** que fala com o ajudante como ele está. Enquanto ele trabalha, isso redireciona o turno.
- O pai pode usar `message_helper` e `close_helper` por nome ou número.

## Onde os ajudantes ficam {#where-helpers-live}

Os ajudantes ficam com o pai pra não lotar a janela.

- Eles pegam o primeiro número livre a partir de `10` e não contam no limite de sessões rodando. Não aparecem na fileira do workspace, na paleta nem no `@all`.
- Até quatro ajudantes abertos por parça, e um ajudante não pode iniciar outro.
- Qualquer coisa que abriria a janela de um ajudante abre a do pai. Arquivar um parça fecha os ajudantes dele.
- Um ajudante que pede algo aparece na linha do pai na [caixa de entrada](/docs/inbox/).

## Quando um ajudante fecha {#when-a-helper-closes}

Um ajudante terminou quando já deu o retorno e não tem nada pendente: nenhuma mensagem sem resposta, aprovação ou cartão de merge, e nenhum turno rodando. Dez minutos depois disso, ou de você responder o retorno dele por último, o ttyl fecha ele.

- Fechar libera o lugar dele entre os quatro. Os retornos dele ficam na conversa do pai.
- Ele fica aberto enquanto o pai não respondeu ao retorno dele, pra o pai ainda poder falar com ele.
- Um ajudante com quem você falou direto fica aberto até você ou o pai fecharem.
- Pra fechar antes, clique no `×` da ficha dele ou em **fechar ajudante** na aba dele. O pai pode chamar `close_helper`.
