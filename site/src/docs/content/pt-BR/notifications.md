---
title: Notificações
description: Sobre o que o ttyl te avisa, as regras que mantêm ele quieto, e como ajustar.
---

As notificações nativas do macOS só aparecem quando a janela do parça **não está visível**. Clicar numa abre a janela.

## O que você vai ver {#what-youll-see}

| Evento | Título | Som |
| --- | --- | --- |
| Resposta | `research` + primeira linha | Pop |
| Aprovação | `research precisa de um sim` | Glass |
| Pergunta | `research tem uma pergunta` | Glass |
| Lembrete | `research ainda está esperando` | Glass |
| Erro | `research deu de cara com um problema` | Basso |
| Rotina pronta | `morning-brief terminou` | Pop |
| Rotina pulada | `A rotina de morning-brief não rodou` | Pop |
| Aviso | `research: Deploy` (um `notify` do parça) | Pop |
| Integração | `Linear está conectado` / `Slack precisa que você entre de novo` | Pop, ou Basso se falhar |

Quem decide o que merece notificação é o ttyld, então um [celular](/docs/phone/) pareado avisa das mesmas coisas. O Mac só decide se mostra cada uma.

## Regras contra barulho {#noise-rules}

- As respostas a uma mensagem `@all` geram uma notificação só: "4 parças responderam".
- Uma pergunta e a resposta que traz ela são a mesma notícia; a segunda em até 15 segundos é descartada.
- No máximo **seis por minuto** somando todos os parças. Erros e aprovações sempre passam.
- Uma pergunta ou aprovação ganha **um** lembrete depois de 5 minutos, e mais nada.
- Os avisos do próprio parça (`notify`) ficam limitados a um a cada dois minutos e seis por hora, e são só pra notícia urgente, nunca resultado ou progresso.
- Parças em [Depois](/docs/inbox/#talk-to-you-later) seguram as notificações até voltarem.
- Um pull request que faz merge [resolve](/docs/inbox/#settled-by-a-merge) o parça dele sem notificação.

## Ajustes {#settings}

**Ajustes › Voz e avisos** (ou **Vozes e notificações…** no menu da barra de menus): uma chave geral, depois chaves pra respostas, perguntas e aprovações, problemas, rotinas, avisos e som, além de **Enviar um teste**. Se o macOS deixa o ttyl notificar faz parte da [configuração inicial](/docs/installation/#first-run-setup).
