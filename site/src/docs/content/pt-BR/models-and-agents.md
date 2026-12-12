---
title: Modelos e agentes
description: Escolha modelo, esforço e modo de permissão por parça, rode parças no Codex ou em outros agentes de código, e fique de olho no uso do seu plano.
---

## Modelo, esforço e permissões {#model-effort-and-permissions}

O botãozinho em fonte mono à direita da barra mostra o modelo do parça chamado. Clique nele pra ver um menu com os três ajustes.

| Ajuste | Opções | Vale |
| --- | --- | --- |
| **Modelo** | Padrão, Opus, Sonnet, Haiku, ou outro agente | O parça reinicia nele com a conversa recente: na hora se estiver parado, depois do turno se estiver ocupado. |
| **Esforço** | Padrão, Baixo, Médio, Alto, Extra alto, Máximo | A partir do próximo passo do parça. Sem reiniciar. |
| **Permissões** | Automático (padrão onde o agente tem), Perguntar antes, Aceitar edições, Só planejar | A partir do próximo passo do parça. Sem reiniciar. |

![O menu de modelos com Modelo, Esforço (Alto escolhido) e Permissões (Só planejar escolhido)](/shots/guide/commands-effort.webp)

- O botão mostra o que não for padrão: `Opus · alto · só planejar`.
- Sem parça chamado, o menu define o modelo do próximo parça novo.
- **Só planejar** lê e planeja mas não muda nada. **Automático** permite ações seguras e pergunta sobre o resto. Parças novos começam em Automático no Claude Code, no Codex e no Antigravity; nos outros agentes, que não têm Automático, começam em Perguntar antes. Os parças que você já tem mantêm o modo que têm, e Ajustes → Geral define o padrão.
- Acesso total nunca é oferecido: a [faixa de pergunta](/docs/answering-asks/) é a rede de proteção do ttyl.

Pela barra ou pela API:

```text
/model opus
/model default
```

```http
PATCH /v1/mates/3   {"model": "opus"}     "" volta pro padrão do perfil
```

O modelo padrão de um perfil fica no `ttyl.json` dele:

```json title="~/ttyl/profiles/work/ttyl.json"
{ "mode": "subscription", "model": "sonnet" }
```

## Outros agentes {#other-agents}

Um parça pode rodar em outro agente de código no lugar do Claude Code. O menu de modelos lista os que estão instalados no seu Mac, cada um com o ícone do fabricante.

| Modelo | Roda |
| --- | --- |
| `codex` / `codex/gpt-5.5` | Codex, no modelo padrão dele ou no que você disser |
| `antigravity` | Antigravity (o `agy acp` do Google) |
| `gemini` | Gemini CLI |
| `opencode`, `cursor`, `copilot`, `goose`, `qwen`, `kimi` | OpenCode, Cursor, GitHub Copilot, Goose, Qwen Code, Kimi Code |

```text
/model codex
/helper codex arruma o build
```

![O menu de modelos com os modelos Claude, depois Codex e Gemini CLI](/shots/guide/commands-agents.webp)

- Cada agente usa **o próprio login**, feito uma vez no Terminal (`codex login`, `gemini`…). O ttyl nunca passa pra ele o seu login do Claude, uma chave de API nem nenhuma variável `TTYL_`, `ANTHROPIC_` ou `CLAUDE_`.
- O Codex roda pelo `codex app-server`; os outros pelo Agent Client Protocol.
- Fila, parar, aprovações e respostas funcionam igual. Redirecionar funciona no Codex; nos outros, a mensagem vai pra fila.
- Trocar um parça pra outro agente começa uma conversa nova lá. O `CLAUDE.md` do perfil vai junto como instruções.
- Por enquanto os outros agentes respondem em texto puro: ainda sem ferramentas, plugins ou conectores do ttyl.

## Medidor de uso {#usage-meter}

Os limites do seu plano Claude, do jeito que o Claude Code informa pros seus parças. Ele fica escondido até você precisar.

- Quando uma janela de uso passa da metade, um anelzinho e `72%` aparecem à esquerda do seletor de modelo, em âmbar quando o Claude Code diz que você está chegando perto.
- Passe o mouse pra ver cada janela: `5 horas: 72% usado, renova 20:30`, `Semanal: 41% usado, renova dom 18:45`.
- O ttyl nunca lê suas credenciais pra isso. Antes de um parça rodar não tem nada pra mostrar, e perfis com chave de API não informam nada.

![A barra de entrada com um anel de uso de 72% ao lado do seletor de modelo](/shots/guide/commands-usage.webp)

### Mandar quando o limite renovar {#send-when-the-limit-resets}

Quando um limite estoura, o medidor vira uma ficha: `● Envia às 20:30`. Aí o [[⏎]] segura a mensagem e o ttyl manda ela um minuto depois da renovação, com você lá ou não. Deixe o trabalho da noite na fila e vá dormir.

- Uma mensagem segurada aparece na fila como `às 20:30`, com **Enviar agora**, **Editar** e `×`.
- Clique na ficha pra trocar pra `Limite até 20:30`: aí as mensagens vão na hora e falham como falhariam.

## Plano ou chave de API {#plan-or-api-key}

Cada [perfil](/docs/profiles/#plan-or-api-key) roda os parças no seu plano Claude (o padrão) ou numa chave de API do Console, cobrada por token.
