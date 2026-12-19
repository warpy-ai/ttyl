---
title: Alternativa ao herdr: ttyl e herdr comparados
description: O ttyl e o herdr ajudam a rodar vários agentes de código ao mesmo tempo. O herdr é um multiplexador de terminal; o ttyl é um app de desktop pra macOS, Windows e Linux feito em volta de parças, uma barra de entrada só e um roteador. Uma comparação justa, com as diferenças ditas na lata.
date: 2026-12-19
author: Lucas Oliveira
---

O [herdr](https://github.com/herdrdev/herdr) e o ttyl resolvem o mesmo problema: você roda vários agentes de código e perde a conta de qual precisa de você. Eles resolvem em lugares diferentes. O herdr mora no seu terminal. O ttyl é um app de desktop.

Esta comparação se baseia no README do próprio herdr e na nossa documentação na data acima. A gente faz o ttyl, então leia com isso em mente, e confira a [documentação](https://herdr.dev/docs/) do herdr pra qualquer coisa que tenha mudado desde então.

## Resumindo {#short-version}

- Fique com o **herdr** se você trabalha no terminal, quer painéis no estilo tmux, quer sessões que continuam rodando depois de fechar o cliente ou perder uma conexão SSH, ou quer um binário só numa máquina remota.
- Fique com o **ttyl** se você quer uma janela de desktop em que cada agente é um parça com nome, fala com eles por uma barra de entrada só, e um roteador decide quem ouve a mensagem que você não endereçou.
- Um não exclui o outro. Os dois rodam os agentes de código que você já tem, logados por você.

## Lado a lado {#side-by-side}

| | herdr | ttyl |
| --- | --- | --- |
| O que é | Multiplexador de terminal pra agentes de código | App de desktop pra macOS, Windows e Linux |
| Onde roda | No seu terminal; um binário em Rust | Numa janela de desktop |
| Licença | Apache 2.0 | Apache 2.0 |
| Agentes | Roda as CLIs de agentes que você usa nos painéis (Claude Code, Codex, Cursor, OpenCode e outros) | Roda Claude Code, Codex, Gemini CLI, Cursor, OpenCode e outros como parças, pelo Claude Agent SDK, `codex app-server` ou Agent Client Protocol |
| Suas credenciais | Os agentes não são modificados | Os agentes não são modificados; o ttyl nunca lê nem guarda as credenciais deles |
| Ver quem precisa de você | Cada painel é marcado como trabalhando, bloqueado ou parado | Cada parça tem um status; um `ask` contorna a aba em âmbar; a caixa de entrada separa eles |
| Falar com os agentes | Você digita no painel do agente | Uma barra de entrada só: `@nome`, `⌘1`–`⌘9`, `@all`, ou deixa o roteador escolher |
| Continuar vivo quando você sai | Um servidor em segundo plano mantém os terminais rodando quando você desanexa ou perde o SSH | Os parças rodam em segundo plano na sua máquina; não tem terminal pra desanexar |
| Várias máquinas | Máquinas locais e SSH salvas numa janela só | Parças podem rodar em [outros hosts](/docs/hosts/): suas próprias máquinas na sua própria conta do Tailscale |
| Agentes usando a ferramenta | CLI e API por socket; agentes podem abrir painéis e conversar entre si | Parças podem chamar [ajudantes](/docs/helpers/) e passar trabalho entre si num time de código; existe uma [CLI](/docs/cli/) e um [servidor MCP](/docs/mcp-server/) |
| Pipeline | Não é um recurso declarado | Mapa da galera: etapas, papéis e pra onde o trabalho vai, num time de código |
| Voz | Não é um recurso declarado | Aperta pra falar ou microfone aberto, transcrito localmente |
| Celular | Não é um recurso declarado | Pareie um celular pelo Tailscale pra ler os parças e responder aos pedidos |
| Plataformas | macOS, Linux e Windows (beta), segundo o README | Builds de macOS, Windows e Linux na [página de download](/pt-BR/download/); Windows e Linux estão em beta |
| Extensão | Plugins; um marketplace foi anunciado | [Plugins](/docs/plugins/), [rotinas](/docs/routines/) e [perfis](/docs/profiles/) |

"Não é um recurso declarado" quer dizer que não achamos no README do herdr, não que seja impossível. Se erramos alguma linha, [abra uma issue](https://github.com/warpy-ai/ttyl/issues) e a gente corrige.

## Onde o herdr está na frente {#where-herdr-is-ahead}

- **Mora onde o pessoal de terminal já trabalha.** Fecha o cliente, volta depois, mantém o layout.
- **Trabalho remoto.** Juntar máquinas locais e SSH numa janela só é uma ideia central, não um extra.
- **Pequeno e rápido.** Um binário em Rust, sem casca de desktop.
- **Teclado primeiro, mouse também.** Teclas de prefixo no estilo tmux e clicar e arrastar, os dois.

## Onde o ttyl está na frente {#where-ttyl-is-ahead}

- **Presença em vez de painéis.** Um parça tem nome, número, status e uma conversa. Você lê a caixa de entrada, não uma parede de terminais.
- **Uma barra de entrada e um roteador.** Você diz o que quer; quem ouve faz parte da frase, ou o roteador descobre. Veja [como o roteador decide](/blog/the-router/).
- **Um time de código.** Parças pm, eng e review que levam uma issue até o pull request, com você só no merge. Veja [time de código](/docs/coding-team/).
- **Voz e celular.** Fale com seus parças e responda a um pedido pelo celular.

[Baixe o ttyl](/pt-BR/download/) ou leia [por que o ttyl é uma galera, não um cockpit](/blog/why-ttyl/).

> O ttyl não tem vínculo com o herdr nem com nenhum fabricante de agente. Os nomes pertencem aos donos.
