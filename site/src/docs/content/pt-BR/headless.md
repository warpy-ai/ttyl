---
title: Host headless
description: Rode o ttyld e seus parças num servidor Linux ou num Mac mini sem o app aberto, configurado com um comando só.
---

Um host headless é uma máquina que roda parças sem ninguém nela: um servidor Linux ligado o tempo todo, ou um Mac mini largado num armário. Ele roda o ttyld como serviço em segundo plano, sem o app. Quem configura é o `ttyl setup --headless`.

> [!NOTE]
> Os hosts estão sendo construídos em etapas. Hoje um host headless roda o ttyld, os parças dele e o listener da tailnet, e você fala com ele pelo `ttyl` via SSH ou pelo celular. Ver os parças dele no app de outra máquina chega com o pareamento de hosts (`ttyl host pair`).

## Antes de começar {#before-you-start}

- **As ferramentas `ttyl` e `ttyld`.** No Linux, instale o `.deb`, o pacote do Arch ou o tarball da CLI (`ttyl-cli_<version>_<target>.tar.gz`) das [releases](/docs/installation/#download) e coloque os dois no `PATH`. No Mac, instale o app uma vez; as ferramentas vêm dentro dele.
- **Um agente de código logado.** Por exemplo o Claude Code: instale e rode `claude auth login` no host. Via SSH ele imprime um link pra você abrir em qualquer navegador.
- **Tailscale**, logado na mesma conta das suas outras máquinas.
- **Entre como você mesmo.** Rode o setup numa sessão SSH ou no console, com o usuário que vai rodar os parças. `su` e `sudo -u` não abrem uma sessão de usuário do systemd, e o setup para com uma mensagem quando ela não existe.

## Rode o setup {#run-setup}

```sh
ttyl setup --headless
```

Ele imprime uma linha por etapa, com um comando pra rodar em cada etapa que ele não consegue terminar sozinho:

```text
ok    ttyld    ~/.config/systemd/user/ttyld.service runs /usr/bin/ttyld
ok    linger   ttyld starts at boot, with nobody logged in
ok    agents   ready: Claude Code; signed out: Codex
           fix: codex login
ok    tailnet  linux-box.tail1234.ts.net (you@example.com)
ok    listener listening on 100.101.102.103:37130

Ready. To add it to your hub, run `ttyl host pair` here.
```

1. **Serviço.** Instala o serviço em segundo plano e sobe o ttyld por ele. Um ttyld que você subiu na mão é parado antes, pro serviço assumir.
2. **Continuar de pé.** Confere o que mantém o serviço rodando sem ninguém na máquina (veja abaixo).
3. **Agentes.** Confere quais agentes de código estão instalados e logados. Pelo menos um precisa estar pronto pra um parça começar.
4. **Tailnet.** Confere se o Tailscale está rodando e logado e liga o listener da tailnet, o mesmo botão de **Ajustes › Celular**. O ttyld escuta só nos endereços do Tailscale do host, porta **37130**, e só deixa entrar a sua própria conta do Tailscale. Veja [como ele é protegido](/docs/phone/#how-its-locked-down).

O setup só mexe na sua própria conta. As correções que pedem `sudo` são impressas pra você rodar. Rodar de novo é seguro: ele regrava o serviço e confere tudo outra vez. Quando ainda falta alguma coisa, ele sai com status 1.

## Linux {#linux}

O ttyld roda como unit de usuário do systemd, `~/.config/systemd/user/ttyld.service`. O systemd reinicia ele quando falha. O log fica em `~/.local/share/ttyl/ttyld.log`.

Sem **lingering**, o systemd para os serviços do seu usuário quando a última sessão acaba, o que num servidor quer dizer quando o SSH cai. O setup liga o lingering. Se o sistema não deixar fazer isso sem root, ele imprime a correção:

```sh
sudo loginctl enable-linger "$USER"
```

Com o lingering ligado, o ttyld sobe no boot sem ninguém logado.

```sh
systemctl --user status ttyld      # está rodando?
journalctl --user -u ttyld         # o que o systemd viu de starts e stops
loginctl show-user "$USER" --property=Linger
```

Tailscale num servidor: instale, depois `sudo systemctl enable --now tailscaled` e `sudo tailscale up --operator="$USER"`. O setup imprime esses comandos quando o Tailscale não está rodando.

## macOS {#macos}

O ttyld roda como launch agent, `~/Library/LaunchAgents/ai.warpy.ttyl.ttyld.plist`, na sua sessão de login. Um Mac mini sem tela precisa de mais duas coisas, e o setup confere as duas:

- **Login automático**, pra sessão (e o ttyld) voltar depois de reiniciar: **Ajustes do Sistema › Usuários e Grupos › Iniciar sessão automaticamente como** a sua conta. O FileVault desliga o login automático, porque o disco pede senha no boot; com o FileVault ligado, alguém precisa desbloquear o Mac depois de cada reinício.
- **Sem repouso do sistema**, pros parças continuarem trabalhando sem ninguém no Mac:

  ```sh
  sudo pmset -a sleep 0 autorestart 1
  ```

  O `autorestart` liga o Mac de novo depois de uma queda de energia.

Se você rodar o setup via SSH antes de alguém entrar no Mac, ele grava o launch agent, e o ttyld sobe no próximo login.

## Conferir depois {#check-on-it-later}

```sh
ttyl doctor            # ferramentas, o serviço e o login
ttyl service status    # se o serviço roda este ttyld e está de pé
ttyl ls                # os parças do host
```
