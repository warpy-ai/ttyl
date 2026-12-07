---
title: Hosts
description: Rode parças em mais de uma máquina sua e fale com todos de uma barra, uma caixa de entrada e um celular só.
---

Com hosts, um ttyl só roda parças em várias máquinas suas: um servidor Linux ligado o tempo todo, um Mac mini largado num armário, seu notebook. Você continua falando com todos os parças de uma barra de entrada, uma caixa de entrada e um celular só.

- Um **host** é uma máquina que roda o ttyld e pode rodar parças. Toda instalação do ttyl é um host.
- O **hub** é o ttyld com que o app, o celular e a CLI `ttyl` conversam. Ele conhece os outros hosts e mostra os parças deles como se fossem dele. Qualquer host pode ser o hub; o melhor é um que fica sempre ligado.
- Um **peer** é um host que o hub pareou.

Cada host roda os próprios parças, com os logins de agente e os workspaces dele. O hub só mostra e repassa suas mensagens. Se o hub dormir, os parças dos peers continuam trabalhando.

> [!NOTE]
> Por enquanto, os hosts são as suas próprias máquinas, na sua própria conta do Tailscale. Um peer precisa estar logado no Tailscale com o mesmo usuário do hub, a mesma checagem que o [acesso pelo celular](/docs/phone/#how-its-locked-down) faz.

## Adicione um host {#add-a-host}

Na máquina nova:

1. No Linux, ou numa máquina sem o app, rode antes `ttyl setup --headless`. Veja [host headless](/docs/headless/).
2. Rode `ttyl host pair`. Ele imprime um código e o nome da máquina na tailnet. O código vale 5 minutos.

```text
Code:  K7QM-4XRP
Host:  linux-box.tail1234.ts.net
```

No hub, abra **Ajustes › Hosts › Adicionar host…** e digite o código e o nome na tailnet. Ou pelo terminal:

```sh
ttyl hosts add K7QM-4XRP --host linux-box.tail1234.ts.net
```

O id do host é uma forma curta do nome dele (`linux-box`) e nunca muda.

## Ajustes › Hosts {#settings-hosts}

Uma linha por host, com:

- uma bolinha de status: online ou offline
- uma barra de carga: parças rodando de um máximo
- o modo: **Sempre**, **Quando ocioso** ou **Manual**
- o máximo de parças
- quando ele foi visto pela última vez

Em cada linha você renomeia o host, muda o modo e o máximo, ou remove ele (`ttyl hosts rm linux-box`). Remover um host faz o hub esquecer ele e os parças dele, e o host corta o acesso do hub.

Embaixo das linhas, **Atividade** lista o que aconteceu: hosts adicionados, renomeados e removidos, e parças iniciados num host.

## A etiqueta do host {#the-host-tag}

Com mais de um host, o avatar de cada parça na barra, na caixa de entrada e no cabeçalho da caixa ganha uma letrinha do host dele: **L** pro `linux-box`, **M** pro `mac-mini`. Com um host só, nada muda.

## Inicie um parça num host {#start-a-mate-on-a-host}

Parças novos começam no hub, a não ser que você escolha outro host:

- **O botão de host**, do lado do botão de modelo na barra de entrada. Ele aparece quando você tem mais de um host e está começando um parça novo.
- **`/host linux-box`** escolhe o host do próximo parça novo. `/host here` volta pra esta máquina.
- **`@linux-box`** no começo de uma mensagem inicia um parça novo nesse host. `@linux-box @scout fix the build` dá o nome scout pra ele.

Escolher o host menos ocupado por você vem depois.

## O painel de hosts {#the-hosts-panel}

`/hosts`, ou **Hosts** na paleta de comandos, abre uma visão da frota acima da barra de entrada: cada máquina com a carga e os parças dela. Escolha um parça pra falar com ele. Mover um parça de um host pra outro vem depois.

## Quando um host cai {#when-a-host-goes-offline}

Os parças dele ficam cinza e mostram **linux-box offline desde 14:02**. Eles podem continuar trabalhando no host. As mensagens que você manda pra eles esperam no hub e saem em ordem quando o host volta; até lá elas aparecem na fila do parça, onde dá pra tirar.

## No celular {#on-the-phone}

O iPhone pareia com o hub, então ele vê os parças de todos os hosts. Com mais de um host, a etiqueta do host aparece nas bolhas da colmeia, e os parças de um host offline ficam cinza.

## Pelo terminal {#from-the-terminal}

```sh
ttyl hosts                                  # cada host, online ou não, e os parças dele
ttyl hosts add <code> --host <tailnet name> # no hub: pareia com um host
ttyl hosts rm <id>                          # no hub: esquece um host
ttyl host pair                              # no host novo: imprime um código
ttyl host status                            # carga, agentes e parças deste host
```

`ttyl hosts add` aceita `--name` pra dar outro nome ao host no hub. `ttyl hosts ls --json` e `ttyl host status --json` imprimem JSON.
