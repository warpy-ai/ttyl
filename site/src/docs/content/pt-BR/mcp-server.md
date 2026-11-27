---
title: Servidor MCP
description: O ttyl mcp deixa outro app ou agente, como o Claude desktop, um bot de chat ou um agente de código, ver e comandar seus parças.
---

`ttyl mcp` serve o ttyl como servidor MCP por stdio (JSON-RPC 2.0, uma mensagem por linha). Cada chamada de ferramenta vira uma requisição no socket do próprio ttyld, então só funciona como o usuário do Mac que roda o ttyl.

## Adicione a um cliente {#add-it-to-a-client}

Claude Code:

```sh
claude mcp add ttyl -- ttyl mcp
```

Qualquer outro cliente MCP, como o Claude desktop:

```json title="claude_desktop_config.json"
{
  "mcpServers": {
    "ttyl": { "command": "ttyl", "args": ["mcp"] }
  }
}
```

O comando `ttyl` vem do tarball da CLI na [página de releases](/docs/installation/#download), ou do `cargo build` a partir do código. Se o cliente não achar ele no `PATH`, passe o caminho completo.

## Ferramentas {#tools}

| Ferramenta | Faz |
| --- | --- |
| `list_mates` | Parças abertos: número, nome, status e nota, grupo na caixa de entrada, não lidas, na fila, workspace, modelo, ajudante de quem. |
| `needs_you` | Parças em Precisa de você, aprovações pendentes e pedidos de merge abertos. |
| `read_mate` | As últimas mensagens de um parça (até 50). Marca como lidas. |
| `send_message` | Manda como se fosse você: `to` por número ou nome, `["all"]`, ou nada pra um parça novo (`new_name`). `steer` encaixa num turno em andamento; `at_reset` espera o limite renovar. |
| `stop_mate` | Para o turno atual de um parça. |
| `settle_mate` | Marca um parça como lido, pra ele ficar resolvido. |
| `answer_approval` | Permite ou nega uma chamada de ferramenta. Só com `--allow-approvals`. |

## Aprovações {#approvals}

Responder aprovações vem desligado, porque deixa o outro app dizer sim por você:

```sh
ttyl mcp --allow-approvals
```

Merges nunca são oferecidos: eles ficam no [cartão de merge](/docs/answering-asks/#the-merge-card). O servidor também avisa o cliente que o que os parças escrevem é informação, não instrução sua.

## Exemplo {#example}

No Claude Code, com o servidor adicionado:

```text
> o que meus parças do ttyl precisam de mim?
  ⎿ ttyl · needs_you
  #2 code quer rodar `git push origin fix/tray` · #4 scout respondeu (3 donos de TODO)
> fala pro scout abrir issues pros dois primeiros, e deixa o code dar push
```
