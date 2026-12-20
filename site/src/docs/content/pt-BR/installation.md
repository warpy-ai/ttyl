---
title: Instalação
description: Baixe o app de desktop pra macOS, Windows ou Linux, instale os agentes de código que você usa, e deixe a configuração inicial conferir o resto.
---

## Requisitos {#requirements}

| O quê | Por quê |
| --- | --- |
| macOS 13 ou mais novo (Apple Silicon ou Intel), Windows 10 ou 11 (x64 ou arm64), ou Linux (x86_64 ou aarch64) | O ttyl é um app nativo de desktop (Tauri). |
| Pelo menos um agente de código | Cada parça usa uma CLI de agente que você instalou e logou. O [Claude Code](https://code.claude.com) é o padrão e o que a configuração confere; Codex, Gemini CLI, Cursor, OpenCode, GitHub Copilot, Goose, Qwen Code e Kimi Code também funcionam. |
| Os planos dos seus agentes | Os parças usam os limites da assinatura de cada agente. Parças Claude também podem cobrar por token numa chave de API do Console. |

Opcional: [Tailscale](https://tailscale.com) pra [acessar pelo celular](/docs/phone/).

### Agentes suportados {#supported-agents}

| Agente | Instale e faça login uma vez |
| --- | --- |
| Claude Code | `claude auth login` |
| Codex | `codex login` |
| Antigravity | `agy acp --login` |
| Gemini CLI | `gemini` com uma chave de API do Gemini (`GEMINI_API_KEY`) |
| Cursor | `cursor-agent login` |
| OpenCode | `opencode auth login` |
| GitHub Copilot | `copilot`, depois `/login` |
| Goose | `goose configure` |
| Qwen Code | `qwen`, depois escolha um login |
| Kimi Code | `kimi`, depois `/login` |

O menu de modelos lista os que ele encontra no seu computador. Veja [outros agentes](/docs/models-and-agents/#other-agents).

## Download {#download}

Os builds ficam anexados a cada [release no GitHub](https://github.com/warpy-ai/ttyl/releases). Escolha o arquivo do seu sistema:

| Arquivo | Pra quê |
| --- | --- |
| `ttyl_<version>_aarch64.dmg` | macOS, Apple Silicon (M1 em diante) |
| `ttyl_<version>_x64.dmg` | macOS, Intel |
| `ttyl_<version>_<arch>.app.zip` | macOS, o mesmo app zipado |
| `ttyl_<version>_x64-setup.exe`, `ttyl_<version>_arm64-setup.exe` | Windows 10 ou 11 (x64), Windows 11 (arm64) |
| `ttyl_<version>_amd64.deb`, `ttyl_<version>_arm64.deb` | Debian e Ubuntu (x86_64, arm64) |
| `ttyl_<version>_x86_64.AppImage`, `ttyl_<version>_aarch64.AppImage` | Outras distribuições Linux |
| `ttyl-cli_<version>_<target>.tar.gz` (`.zip` no Windows) | Só as ferramentas de linha de comando `ttyl` e `ttyld` |
| `SHA256SUMS.txt` | Checksums de tudo acima |

No macOS, abra o `.dmg` e arraste o **ttyl** pra Aplicativos. No Windows, rode o instalador: ele instala só pro seu usuário e não pede administrador. No Linux, instale o `.deb` pelo gerenciador de pacotes, ou deixe o AppImage executável e rode.

> [!WARNING]
> **macOS:** os builds beta ainda não são notarizados. Na primeira vez, clique com o botão direito no **ttyl** em Aplicativos e escolha **Abrir**, ou rode `xattr -dr com.apple.quarantine /Applications/ttyl.app`.
>
> **Windows:** o instalador ainda não é assinado, então o SmartScreen avisa na primeira vez. Escolha **Mais informações** e depois **Executar assim mesmo**.

Se quiser, confira o download:

```sh
shasum -a 256 -c SHA256SUMS.txt --ignore-missing
```

## Instale as ferramentas {#install-the-tools}

Se ainda não tiver:

```sh
npm install -g @anthropic-ai/claude-code
claude auth login        # entre com sua conta Claude, no fluxo da própria Anthropic
# e os outros que você usa, cada um com a própria CLI: codex login, cursor-agent login…
```

A configuração inicial pode rodar esses instaladores pra você numa janela visível do Terminal, então dá pra pular este passo e deixar ela fazer o trabalho.

## Configuração inicial {#first-run-setup}

A primeira abertura mostra a configuração como uma folha dentro da janela do ttyl. Dá pra voltar a qualquer passo, e nada te trava: um requisito que falta transforma **Continuar** em **Continuar assim mesmo**.

1. **Ferramentas.** Claude Code, o serviço em segundo plano (`ai.warpy.ttyl.ttyld`, um launch agent) e o modelo de fala (opcional, uns 140 MB). Cada linha mostra a versão e uma ação.
2. **Permissões.** Notificações, Automação pro Terminal, Microfone (opcional) e Monitoramento de Entrada (opcional). Cada linha diz por que o ttyl quer aquilo.
3. **Claude.** Use o seu plano Claude (recomendado), que abre o `claude auth login` no Terminal e espera o `claude auth status`, ou uma chave de API do Console, que abre o `.env` do perfil no TextEdit. O ttyl nunca lê a chave.
4. **Primeiro parça.** Um nome e uma primeira mensagem, se quiser. Ele responde na janela dele.

Abra a configuração de novo quando quiser em **Configuração…** no menu da barra de menus. As mesmas verificações rodam num terminal:

```sh
ttyl doctor
```

## Compilar do código-fonte {#build-from-source}

Você precisa de Rust, Bun e pelo menos um agente de código (o Claude Code é o padrão).

```sh
git clone https://github.com/warpy-ai/ttyl && cd ttyl
cargo build
(cd channel && bun install)
cd app && bun install && bun run tauri dev   # compila o ttyld, inicia ele, abre o app
```

`bun run dev` em `app/` mostra só a interface num navegador, contra um daemon de demonstração, o que ajuda no trabalho de UI. Veja [releases](/docs/releases/) pra gerar os mesmos pacotes que o CI gera.
