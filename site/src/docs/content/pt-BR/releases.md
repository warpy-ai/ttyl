---
title: Releases
description: Como os builds do ttyl são feitos: crie a tag de uma versão, e o CI compila o app de desktop pra macOS, Windows e Linux e anexa à release no GitHub.
---

## Fazer uma release {#cut-a-release}

Dê push numa tag que começa com `v`:

```sh
git tag v0.1.0-beta.2
git push origin v0.1.0-beta.2
```

O workflow Release (`.github/workflows/release.yml`) compila no `macos-15` e no `macos-15-intel` (macOS), no `ubuntu-22.04` e no `ubuntu-22.04-arm` (Linux), e no `windows-latest` e no `windows-11-arm` (Windows), e anexa à release daquela tag no GitHub:

| Arquivo | O quê |
| --- | --- |
| `.dmg`, `.app.zip` (macOS), `-setup.exe` (Windows), `.deb`, `.AppImage` (Linux), `.pkg.tar.zst` (Arch) | O app. Os nomes exatos estão na [tabela de instalação](/docs/installation/) |
| `ttyl-cli_<version>_<target>.tar.gz` (`.zip` no Windows) | Só o `ttyl` e o `ttyld` |
| `SHA256SUMS.txt` | Checksums |

- A versão vem da tag.
- Uma tag com `-` (`v0.1.0-beta.1`) vira uma **prerelease**.
- Pra recompilar uma tag que já existe, rode o workflow na mão com o nome dela.

## Compilar localmente {#build-locally}

```sh
sh scripts/release-build.sh                       # alvo da máquina
sh scripts/release-build.sh x86_64-apple-darwin   # ou escolha um
ls dist/release/
```

## O que vai no pacote {#whats-in-the-bundle}

O pacote do macOS:

```text
ttyl.app/Contents/
  MacOS/ttyl                    o app
  MacOS/ttyld                   o daemon
  MacOS/ttyl-worker             o worker dos parças, compilado com Bun
```

O Claude Code e os outros agentes de código vêm da máquina de quem usa, não do pacote. Quem usa não precisa do Bun.

## Assinatura e notarização {#signing-and-notarization}

Sem os secrets da Apple, os builds saem com assinatura ad-hoc e sem notarização (na primeira vez, a pessoa clica com o botão direito › Abrir). Adicione estes secrets no repositório pra ligar a assinatura e a notarização:

| Secret | O quê |
| --- | --- |
| `APPLE_CERTIFICATE` | Base64 de um `.p12` Developer ID Application |
| `APPLE_CERTIFICATE_PASSWORD` | A senha dele |
| `APPLE_SIGNING_IDENTITY` | `Developer ID Application: Name (TEAMID)` |
| `APPLE_API_KEY`, `APPLE_API_ISSUER`, `APPLE_API_KEY_P8` | Chave de API do App Store Connect (preferível) |
| `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID` | Ou um Apple ID com senha específica de app |
