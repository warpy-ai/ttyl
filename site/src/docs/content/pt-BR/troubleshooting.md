---
title: Solução de problemas
description: Confira a configuração com o ttyl doctor, ache o log do daemon e resolva os suspeitos de sempre.
---

## Comece pelo doctor {#start-with-doctor}

```sh
ttyl doctor
```

Ele confere o Claude Code, o serviço em segundo plano e o login do Claude Code, igual a **Configuração…** no menu da barra de menus.

## Logs {#logs}

```sh
tail -f ~/Library/Application\ Support/ttyl/ttyld.log
ttyl watch                      # eventos ao vivo do daemon
```

## Problemas comuns {#common-problems}

### O app diz que não consegue falar com o ttyld {#the-app-says-it-cant-reach-ttyld}

O serviço em segundo plano não está rodando. Abra **Configuração… › Ferramentas** e instale o serviço, ou confira na mão:

```sh
launchctl list | grep ai.warpy.ttyl
```

### Um parça nunca responde {#a-mate-never-answers}

- O agente do parça está logado? No Claude Code, `claude auth status` deve mostrar sua conta; se não, rode `claude auth login`. Outros agentes fazem login pela própria CLI (`codex login`, `cursor-agent login`…, veja a [instalação](/docs/installation/#supported-agents)).
- Você bateu num limite de uso? O medidor ao lado do seletor de modelo vira `Envia às 20:30`; veja [mandar quando o limite renovar](/docs/models-and-agents/#send-when-the-limit-resets).
- Ele está esperando por você? Aperte [[⌘0]] e olhe em *Precisa de você*.
- Num perfil com chave de API, confira se `~/ttyl/profiles/<name>/.env` tem `ANTHROPIC_API_KEY`.

### Um parça está travado {#a-mate-is-stalled}

Um anel vazado quer dizer sem progresso faz um tempo. [[⌘.]] para o turno; `ttyl restart <mate>` reinicia um parça cuja sessão morreu, com a conversa recente.

### Não consigo iniciar outro parça {#i-cant-start-another-mate}

As sessões rodam até onde a memória livre do seu Mac comporta, no mínimo três e no máximo 32. Com pressão de memória no macOS não começam mais, e com pressão crítica só uma roda. O ttyl resolve o parça parado há mais tempo pra abrir espaço; quando todos estão ocupados, a mensagem pra um parça dormindo espera até um terminar, e o status dele avisa. Pra abrir espaço agora, arquive um ([[⌘⇧W]]) ou resolva um na caixa de entrada ([[⌘E]]).

### A voz não me escuta {#voice-doesnt-hear-me}

Confira **Ajustes do Sistema › Privacidade e Segurança › Microfone** pro ttyl, e se o modelo de fala terminou de baixar em **Configuração… › Ferramentas**. Adicione nomes difíceis em **Palavras pra reconhecer**.

### As notificações não aparecem {#notifications-dont-show}

Elas só aparecem quando a janela do parça não está visível. Confira **Ajustes › Voz e avisos** e **Enviar um teste**, depois os ajustes de notificação do próprio macOS pro ttyl.

### Uma integração diz "Entre de novo" {#an-integration-says-sign-in-again}

O provedor recusou renovar um token. Clique em **Entrar** em **Ajustes › Apps**.

### O app não abre ("desenvolvedor não identificado") {#the-app-wont-open-unidentified-developer}

Os builds beta ainda não são notarizados. Clique com o botão direito no ttyl em Aplicativos e escolha **Abrir**, ou:

```sh
xattr -dr com.apple.quarantine /Applications/ttyl.app
```

## Ainda travado? {#still-stuck}

Abra uma issue no [GitHub](https://github.com/warpy-ai/ttyl/issues) com a saída do `ttyl doctor` e o fim do `ttyld.log`.
