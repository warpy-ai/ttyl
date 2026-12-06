---
title: Ajustes
description: O painel de ajustes, as abas dele e os padrões com que o ttyl começa.
---

Abra os ajustes com `/settings [aba]`, [[⌘K]] e o nome de uma aba, ou pelo menu da barra de menus. Eles abrem em **Geral** como uma folha dentro da janela, com uma barra lateral de abas; [[Esc]] ou `×` fecha.

| Aba | O que tem |
| --- | --- |
| **Geral** | Idioma, com o que parças e workspaces novos começam, e todos os [atalhos de teclado](/docs/keyboard-shortcuts/). |
| **Workspaces** | Nome, pasta, repositórios, contexto e ambiente de cada [workspace](/docs/workspaces/#workspace-settings). |
| **Skills** | [Skills e plugins](/docs/plugins/) que seus parças carregam. |
| **Time** | O [time de código](/docs/coding-team/): repositório, papéis, rotina de triagem, execuções recentes e um gráfico de atividade. |
| **Rotinas** | [Rotinas](/docs/routines/): horário, prompt, pausa, **Rodar agora**. |
| **Perfis** | [Perfis](/docs/profiles/): parças e rotinas que usam cada um, modo, **Remover…**. |
| **Apps** | [Apps](/docs/integrations/) que os parças podem usar, em todo perfil ou nos que você escolher. |
| **Celular** | [Acesso pelo celular](/docs/phone/) e aparelhos pareados. |
| **Voz e avisos** | [Voz](/docs/voice/), palavras pra reconhecer, respostas em voz alta e vozes, [notificações](/docs/notifications/). |
| **Sobre** | Versão, créditos e licenças. |

## Padrões {#defaults}

| Ajuste | Padrão |
| --- | --- |
| Mostrar a janela | [[⌥Space]] |
| Modo de voz | Desligado |
| Segurar para falar | [[⌃⌥Space]] (segurando) |
| Ler respostas em voz alta | Quando eu falar |
| Vozes | Vozes do Mac, uma diferente por parça |
| Notificações | Ligadas, menos quando a janela está visível |
| Máximo de parças abertos | 9 (ajudantes não contam) |
| Agente dos parças novos | Claude Code |
| Permissões dos parças novos | Perguntar antes |
| Touch ID pra Permitir | Por perfil, desligado |
| Aparência | Segue o sistema |
| Idioma | O mesmo do macOS |

## Acessibilidade {#accessibility}

- Dá pra chegar em toda superfície pelo teclado. O VoiceOver lê os ícones como "Parça 3, research, rodando, lendo 4 arquivos".
- O status nunca depende só de cor.
- Reduzir Movimento troca animação por transição suave; Reduzir Transparência deixa o vidro opaco.

## Onde as coisas ficam {#where-things-live}

| Caminho | O quê |
| --- | --- |
| `~/Library/Application Support/ttyl/` | Dados do ttyld: `ttyl.db`, plugins, arquivos `.env` dos workspaces, `ttyld.log` |
| `~/ttyl/profiles/` | [Perfis](/docs/profiles/), com commit toda noite num repo git local |
| `~/ttyl/repos/<owner>/<name>` | Repositórios clonados do GitHub, a menos que **Geral** indique outra pasta |
| Chaves do macOS, `ai.warpy.ttyl` | Tokens de integração, seu login do GitHub, chaves dos provedores de voz |
