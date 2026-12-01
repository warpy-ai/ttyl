---
title: Perfis e memória
description: Um perfil é uma pasta de arquivos comuns que decide quem um parça é: persona, memória, skills, conectores e permissões.
---

## O que é um perfil {#what-a-profile-is}

O Claude Code carrega tudo que um parça sabe da pasta do perfil dele, então um perfil é só um monte de arquivos que você pode ler, editar e versionar. Vários parças podem rodar no mesmo perfil ao mesmo tempo.

```text
~/ttyl/profiles/research/
  CLAUDE.md               persona, regras e um índice dos arquivos de memória
  ttyl.json               {"mode": "subscription" | "api_key", "model"?}
  memory/                 notas que os parças escrevem e releem
  .claude/settings.json   listas de permitir e negar, ajustes do sandbox
  .claude/skills/         skills que esse perfil pode usar
  .mcp.json               conectores (servidores MCP)
  .env                    chave de API, só no modo api-key (0600)
  workspaces/<mate-id>/   espaço de rascunho e worktrees, um por parça
```

O ttyl instala dois na primeira abertura: `default` (conversa geral, busca na web, notas) e `code` (checkouts de repo, testes, rascunhos de PR, com o sandbox do Claude Code ligado).

## Gerencie os perfis {#manage-profiles}

No app: **Perfis…** no menu da barra de menus, ou **Ajustes › Perfis**. Um perfil novo copia persona, skills, conectores e ajustes de outro, nunca a memória nem os tokens.

```sh
ttyl profiles                          # lista
ttyl profiles new work --from code     # copia persona, skills, conectores (não a memória)
ttyl profiles rm old                   # manda pra pasta de lixo
ttyl move research work                # reinicia o parça "research" no perfil "work"
```

## Persona e tempero {#persona-and-spice}

O `CLAUDE.md` do perfil define quem são os parças dele. Os parças são úteis antes de tudo, breves, com opinião, e têm direito a uma linha de humor seco, nunca às suas custas. O nível de `spice` ajusta isso:

| Nível | Nome | O que muda |
| --- | --- | --- |
| 0 | Sóbrio | Sem humor. Neutro e curto. Bom pra perfis de trabalho. |
| 1 | Simpático | Amigável, com um toque leve de vez em quando. |
| 2 | Espirituoso | Padrão. Uma linha seca quando o clima deixa. |
| 3 | Sem filtro (de leve) | Zoa o seu código (com carinho). Nunca pra perfis que lidam com outras pessoas. |

Mude no meio da conversa: `pega leve`, `spice 3` ou `fica sem graça` define pra aquele parça até ele ser arquivado.

## Memória {#memory}

A memória é do perfil, então o que um parça aprende o próximo já sabe.

- **Lembrado**: fatos duradouros sobre você e o seu trabalho (pessoas, projetos, preferências, decisões e o porquê), e correções, pra nenhum parça repetir um erro.
- **Nunca lembrado**: segredos, tokens, qualquer coisa que você marcar como privada, detalhes de tarefas pontuais.
- Cada escrita mostra uma fichinha `anotado` na janela. Passe o mouse pra ver o que foi anotado; clique pra abrir o arquivo.
- Arquivar um parça dá a ele um último turno pra salvar o que for duradouro.
- `esquece isso` ou `esquece o que você sabe sobre X` tira a entrada e diz o que foi tirado.

A memória é Markdown comum em `memory/`, um arquivo por assunto, com índice no `CLAUDE.md`.

> [!TIP]
> O ttyld faz commit de `~/ttyl/profiles` num repositório git local toda noite (depois das 03:00), então dá pra revisar ou desfazer o que os parças aprenderam. Arquivos `.env` e workspaces são ignorados, então chaves nunca entram no histórico.

```sh
cd ~/ttyl/profiles && git log --stat -5
```

## Permissões e skills {#permissions-and-skills}

- `.claude/settings.json` guarda as listas de permitir e negar do Claude Code. Ferramentas só de leitura e comandos de teste com nome são permitidos; escritas fora da pasta do parça, chamadas de rede que mandam dados e pushes no git precisam da [sua aprovação](/docs/answering-asks/).
- `.claude/skills/` guarda skills padrão do Claude Code.
- `.mcp.json` lista os conectores. O ttyld passa eles pra cada sessão, então carregam sem a pergunta de aprovação de projeto do Claude Code. Os serviços nativos são [integrações](/docs/integrations/); comandos e agentes compartilhados são [plugins](/docs/plugins/).

## Plano ou chave de API {#plan-or-api-key}

Todo parça roda sem interface pelo Claude Agent SDK. O modo do perfil decide como ele faz login:

| | Assinatura (padrão) | Chave de API |
| --- | --- | --- |
| Roda | O seu `claude` instalado, com o login do `claude auth login` | O Claude Code do próprio SDK |
| Cobrança | Os limites de uso do seu plano | Por token na sua organização do Console |
| Chave | – | `ANTHROPIC_API_KEY` no `.env` do perfil |

```sh
ttyl profiles mode work api-key          # ou: subscription
printf 'ANTHROPIC_API_KEY=sk-ant-...\n' > ~/ttyl/profiles/work/.env
chmod 600 ~/ttyl/profiles/work/.env
```

Dá pra trocar em **Ajustes › Perfis** também. O ttyld só confere se o arquivo da chave existe; ele nunca lê a chave, a captura noturna nunca faz commit dela, e uma cópia de perfil nunca leva ela.
