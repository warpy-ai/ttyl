---
title: Skills e plugins
description: Adicione skills e plugins do Claude Code uma vez, pra todos os perfis ou só alguns: comandos, skills, agentes, hooks e servidores MCP.
---

Um plugin é um plugin padrão do Claude Code, então um feito pro Claude Code funciona no ttyl do jeito que está:

```text
my-plugin/
  .claude-plugin/plugin.json
  commands/      comandos de barra
  skills/        skills
  agents/        subagentes
  hooks/         hooks
  .mcp.json      servidores MCP
```

## Adicione um plugin {#add-a-plugin}

Pela barra de entrada, por **Ajustes › Skills** ou pela CLI. Na aba Skills, cole a origem na busca e aperte **Procurar**: o ttyl mostra o que achou antes de salvar qualquer coisa. Uma origem pode ser uma pasta, um `.zip`, uma URL git, um link do GitHub `…/tree/<ref>/<path>` ou `owner/repo`:

```text
/plugin add owner/repo
/plugin add ~/code/my-plugin
/plugin add https://github.com/acme/plugins/tree/main/review
/plugin add acme/marketplace review          # um marketplace: diga o nome do plugin
/plugin                                      # lista
/plugin remove review
```

```sh
ttyl plugin                      # lista
ttyl plugin add owner/repo
ttyl plugin add ./my-plugin.zip
ttyl plugin rm my-plugin
```

Adicionar um nome que já existe substitui o antigo, e é assim que você atualiza um plugin.

![O menu de barra listando comandos do plugin pstack ao lado de /goal e /compact](/shots/guide/commands-slash.webp "Os comandos dos plugins entram no menu de barra como /plugin:nome.")

## Skills avulsas {#single-skills}

A aba Skills também adiciona skills avulsas: uma pasta com `SKILL.md` em vez de um plugin inteiro. Cole o link de uma pasta de skills (por exemplo `anthropics/skills`), escolha as que você quer e quem recebe (todos os perfis, ou só alguns), e o ttyl copia cada uma pro `.claude/skills/` desses perfis. Um parça chama ela como `/<nome>`.

O ttyl também traz algumas skills de partida (`/change-review`, `/release-notes`, `/standup`, `/plain-edit`) que você adiciona com um clique. **Quem…** numa skill adicionada muda quais perfis têm ela. As skills que você mesmo escreveu no `.claude/skills/` de um perfil ficam como estão.

## Como os parças carregam {#how-mates-load-them}

- O ttyld copia cada plugin pra `<data>/plugins/<name>/` (sem `.git` nem symlinks, no máximo 200 MB, no máximo 32 plugins), então ele segue funcionando quando o download some.
- O worker de cada parça lê a lista antes de todo turno. Quando ela muda, a sessão reinicia e retoma a conversa, então a **próxima mensagem** já tem o conjunto novo. Não precisa reiniciar o parça.
- Só a lista do ttyl é carregada. Os plugins que você instalou no seu próprio Claude Code não, então a sua configuração do terminal e os seus parças ficam separados.

## Comandos e skills {#commands-and-skills}

Os comandos e skills de um plugin entram no [menu de barra](/docs/commands/#plugin-commands) como `/<plugin>:<nome>`, com descrição e dica de argumentos. A linha vai pro parça chamado do jeito que você digitou, e o Claude Code roda ela; o resultado é a resposta na janela do parça.

```text
/huddle:unslop src/app.ts
```

Plugins que espalham trabalho pra agentes em segundo plano (como o fanout e o panel do huddle) ganham [ajudantes](/docs/helpers/) que você pode acompanhar e redirecionar.

> [!WARNING]
> Hooks e servidores MCP de um plugin rodam no seu Mac. Adicione plugins em que você confia. As chamadas de ferramenta de um plugin ainda passam pelo cartão de aprovação como qualquer outra ferramenta.
