---
title: Introdução
description: O ttyl coloca uma turma de agentes de código no seu desktop (Claude Code, Codex, Gemini CLI, Cursor, OpenCode e outros), cada um um "parça" com quem você fala por uma barra só, digitando ou por voz.
---

ttyl (*talk to you later*, "falo com você depois") é um app de desktop para macOS, Windows e Linux: uma janela só, tipo um multiplexador de terminal onde cada sessão é um parça. Cada conversa é um **parça**: uma sessão de verdade de um agente de código rodando na sua máquina, com a própria sessão na janela, o próprio status e o próprio número. Você fala com um parça, com vários ou com todos pela barra de entrada na parte de baixo da janela, e eles seguem trabalhando enquanto você faz outra coisa.

Um parça pode rodar em qualquer agente de código que você já assina, e a mesma turma pode misturar vários:

| Agente | Fabricante | Escolha com |
| --- | --- | --- |
| Claude Code (padrão) | Anthropic | `/model opus`, `sonnet`, `haiku` |
| Codex | OpenAI | `/model codex` |
| Antigravity | Google | `/model antigravity` |
| Gemini CLI | Google | `/model gemini` |
| Cursor | Anysphere | `/model cursor` |
| OpenCode | SST | `/model opencode` |
| GitHub Copilot | GitHub | `/model copilot` |
| Goose | Block | `/model goose` |
| Qwen Code | Alibaba | `/model qwen` |
| Kimi Code | Moonshot AI | `/model kimi` |

Cada agente usa a sua própria assinatura, com login feito uma vez na CLI dele. Veja [modelos e agentes](/docs/models-and-agents/#other-agents).

```text
┌──────────────┐ ┌──────────────┐ ┌──────────────┐
│ #1 pesquisa  │ │ #2 código    │ │ #3 revisão   │   janelas dos parças, lado a lado
│ …            │ │ …            │ │ …            │
└──────────────┘ └──────────────┘ └──────────────┘
   ┌────────────────────────────────────────┐ ┌─────────────────┐
   │ @code arruma o teste instável    opus  │ │ 1 ●●●   2 ●     │  barra · workspaces
   └────────────────────────────────────────┘ └─────────────────┘
```

## O que é um parça {#what-a-mate-is}

Um parça é uma sessão de agente de código com um pouco de identidade: um número de `1` a `9`, um nome que ele mesmo sugere (`invoices`, `tray-repro`), uma cor e um status que você lê de relance.

| Status | O que quer dizer |
| --- | --- |
| rodando | Trabalhando num turno. A borda do ícone enche e esvazia. |
| esperando | Parado, pronto pra você. |
| perguntando | Precisa de um sim, de uma resposta ou de um merge. O anel pulsa em âmbar. |
| travado | Sem progresso faz um tempo. Um anel vazado. |
| erro | Algo falhou. Um selo vermelho. |

Os parças Claude rodam pelo Claude Agent SDK oficial, usando o binário `claude` que você já tem instalado e logado com `claude auth login`. Os parças Codex rodam pelo `codex app-server`, e os outros pelo Agent Client Protocol, cada um na própria CLI e com o próprio login. Não tem janela de terminal pra ficar vigiando, e o ttyl nunca lê, copia nem guarda as credenciais de nenhum agente.

## As peças {#the-pieces}

- **[Barra de entrada](/docs/input-bar/)**: um campo só pra todos os parças. `@nome`, `⌘1`–`⌘9`, `@all` ou um `nome,` no começo decidem quem escuta.
- **[Sessões](/docs/boxes-and-tiling/)**: uma por parça aberto, com a conversa e um painel lateral pra terminais, arquivos e pull requests. Elas se organizam sozinhas lado a lado e nunca se sobrepõem.
- **[Workspaces](/docs/workspaces/)**: grupos numerados de parças na barra de título, cada um com a própria pasta, worktrees do git, ambiente e uma nota de contexto.
- **[Caixa de entrada](/docs/inbox/)**: [[⌘B]] ou [[⌘0]] separa cada parça em *Precisa de você*, *Trabalhando*, *Depois* e *Resolvidos*.
- **[Ajudantes](/docs/helpers/)**: parças que outros parças iniciam pra uma parte do trabalho, mostrados num painel lateral.
- **[Perfis](/docs/profiles/)**: a pasta onde um parça roda: persona, memória, skills, conectores e permissões como arquivos comuns.
- **[Plugins](/docs/plugins/)**, **[integrações](/docs/integrations/)** e **[rotinas](/docs/routines/)**: o que os parças podem usar, e quando rodam sem você.

## Por onde seguir {#where-to-go-next}

1. [Instale o ttyl](/docs/installation/) e passe pela configuração inicial.
2. Siga os [primeiros passos](/docs/quick-start/) pra iniciar seus primeiros parças.
3. Deixe os [atalhos de teclado](/docs/keyboard-shortcuts/) abertos numa aba. Aperte [[⌘K]] aqui a qualquer hora pra buscar nos docs.

> [!NOTE]
> O ttyl não tem vínculo com a Anthropic, a OpenAI, o Google nem nenhum outro fabricante de agente. Cada agente roda sem modificação e com o seu login; veja [privacidade e segurança](/docs/privacy-and-safety/).
