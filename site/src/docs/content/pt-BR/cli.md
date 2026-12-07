---
title: CLI
description: O comando ttyl fala com o mesmo daemon que o app. Automatize seus parças, confira a configuração com ttyl doctor e gerencie perfis, rotinas, plugins e o time.
---

`ttyl` é um cliente pequeno do `ttyld`, o daemon em segundo plano que cuida de todos os parças. Ele conversa pelo socket Unix do ttyld (`--socket`, ou `TTYL_SOCKET`), então tudo que você faz na CLI aparece no app na hora.

```sh
ttyl --help
ttyl <command> --help
```

## Parças {#mates}

```sh
ttyl ls                                   # parças abertos
ttyl new --name scout --profile code      # inicia um
ttyl send "o que tem na minha agenda?"    # sem alvo: um parça novo
ttyl send @1 "e amanhã?"                  # por número
ttyl send @research olha os comentários do PR   # por nome
ttyl send @all daily, por favor
ttyl log research                         # a conversa dele
ttyl rename 3 api
ttyl restart research                     # um parça cuja sessão morreu
ttyl archive research                     # salva a memória, sai da lista, guarda as sessões
ttyl archived                             # arquivados nos últimos 30 dias
ttyl reopen <id>
ttyl watch                                # mostra eventos ao vivo
ttyl status                               # quem está fazendo o quê
ttyl status --line                        # uma linha só, pra statusline
ttyl ls --json                            # pra scripts e plugins de editor
ttyl log research --last 5 --json
```

## Perguntando sobre código {#asking-about-code}

`ttyl ask` manda pra um parça um trecho de código com a sua pergunta e, com `--wait`, imprime a resposta àquela mensagem. É o que o [plugin do Neovim](/docs/neovim/) usa, e funciona em qualquer shell.

```sh
ttyl ask eng --file src/refs.ts --lines 42-51 --wait "por que isso ignora refs entre parênteses?"
git diff | ttyl ask review --stdin --lang diff --wait "tem algo arriscado aqui?"
bun test 2>&1 | ttyl ask eng --stdin --wait "por que isso falhou?"
ttyl ask 3 --wait --json "status?"        # {mate, msg_id, reply, options}
```

O alvo é um número, um nome ou um nome novo (aí um parça novo começa). `--steer` deixa um parça ocupado receber no meio do turno. `--timeout` (segundos, padrão 900) limita a espera.

## Aprovações {#approvals}

```sh
ttyl approvals                            # chamadas de ferramenta pendentes
ttyl allow <approval>
ttyl deny <approval>
```

## Perfis {#profiles}

```sh
ttyl profiles                             # lista
ttyl profiles new work --from code        # persona, skills, conectores (não a memória)
ttyl profiles rm work                     # vai pra pasta de lixo
ttyl profiles mode work api-key           # ou: subscription
ttyl move research work                   # reinicia um parça em outro perfil
```

## Rotinas {#routines}

```sh
ttyl routines
ttyl routines add morning-brief "0 8 * * 1-5" "Resume minha caixa de entrada" [--profile work]
ttyl routines run <id>
ttyl routines on <id>
ttyl routines off <id>
ttyl routines rm <id>
```

## Integrações {#integrations}

```sh
ttyl integrations [--profile work]
ttyl integrations connect linear --profile work
ttyl integrations disconnect linear --profile work
ttyl integrations app slack --client-id 123.456    # segredo do TTYL_CLIENT_SECRET ou do stdin
```

## Plugins {#plugins}

```sh
ttyl plugin
ttyl plugin add owner/repo
ttyl plugin add https://github.com/acme/plugins marketplace-plugin
ttyl plugin rm my-plugin
```

## Time de código {#coding-team}

```sh
ttyl team                                 # status de cada papel
ttyl team setup ~/code/my-app
ttyl team runs
ttyl team merges
ttyl team merge <id>
ttyl team decline <id> por favor adiciona um teste
```

## Outros {#other}

```sh
ttyl doctor                               # confere Claude Code, o serviço e o login
ttyl service install                      # roda o ttyld como serviço (launchd; systemd no Linux)
ttyl service status
ttyl setup --headless                     # prepara um servidor ou Mac mini pra rodar parças (veja Host headless)
ttyl mcp [--allow-approvals]              # serve o ttyl por MCP no stdio
```

## As teclas globais do app {#the-apps-hotkeys}

O que as teclas globais fazem, como comandos pro desktop ligar a teclas onde o ttyl não consegue registrar as dele ([Linux no Wayland](/docs/keyboard-shortcuts/#linux-on-wayland)):

```sh
ttyl app toggle                           # o que o ⌥Space faz
ttyl app talk start                       # segurar para falar: aperta…
ttyl app talk stop                        # …e solta
ttyl app talk toggle                      # começa, ou para e manda
ttyl app open-mic                         # o que o ⌥⌘V faz
```

## O daemon {#the-daemon}

O `ttyld` roda como launch agent (`ai.warpy.ttyl.ttyld`), instalado pela configuração inicial, então parças e rotinas seguem rodando com o app fechado.

No Linux, o `ttyl service install` grava uma unit de usuário do systemd (`~/.config/systemd/user/ttyld.service`) e liga o lingering, então o ttyld sobe no boot e segue rodando depois que você sai do SSH. O log fica em `~/.local/share/ttyl/ttyld.log`.

Numa máquina sem o app, o `ttyl setup --headless` faz isso e confere o resto: lingering, o login dos agentes e o listener da tailnet. Veja [Host headless](/docs/headless/).

```sh
ttyld                     # motor padrão: o worker do Agent SDK, sem terminais
ttyld --engine tmux       # opcional: sessões interativas do claude no tmux
ttyld --engine manual     # só a encanação, pra desenvolvimento
```
