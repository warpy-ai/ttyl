---
title: GitHub
description: Entre uma vez com o GitHub App do ttyl pra escolher repositórios pros workspaces, e veja como os pull requests dos parças aparecem nas janelas deles.
---

O ttyl usa o GitHub de dois jeitos separados:

| | Pra quê | Logado como |
| --- | --- | --- |
| **GitHub App do ttyl** | Listar e clonar seus repositórios no formulário do workspace | Você, uma vez, pelo app. Só leitura. |
| **Integração com o GitHub** | Parças abrindo PRs, comentando, lendo issues | Por [perfil](/docs/profiles/), pelas [integrações](/docs/integrations/) |

## Entre com o GitHub {#sign-in-with-github}

Na lista de repositórios de um workspace, escolha **Entrar com o GitHub…**. O ttyl usa o device flow do GitHub, então não tem callback nem segredo dentro do app.

1. O seu código de uso único aparece grande num cartão âmbar.
2. **Copiar o código e abrir o GitHub** copia o código e abre `github.com/login/device`. Cole ali.
3. De volta no ttyl, o cartão some sozinho e seus repositórios preenchem a lista, os com push mais recente primeiro.

![O código de login do GitHub num cartão âmbar com Copiar o código e abrir o GitHub](/shots/guide/new-workspace-github.webp)

- **Mudar os repositórios** (no rodapé da lista) escolhe, no GitHub, o que o app pode ver.
- **Sair** esquece o login.
- O token fica nas Chaves do macOS (`ai.warpy.ttyl` / `github:owner`), nunca num arquivo ou numa resposta de API.

## Clonagem {#cloning}

Um repositório escolhido do GitHub é clonado quando você salva o workspace, em:

```text
~/ttyl/repos/<owner>/<name>
```

Pra clonar em outro lugar, escolha uma pasta em **Ajustes › Geral**; os clones vão pra `<pasta>/<owner>/<name>`. Se já estiver lá, é reaproveitado. O token chega ao git por variáveis de ambiente como um `http.extraheader`, então nunca é gravado na config do clone.

## Pull requests nas janelas {#pull-requests-in-boxes}

Quando um parça vincula um pull request, uma ficha aparece no cabeçalho da janela: verde enquanto aberto, cinza como rascunho, roxa depois do merge, vermelha se fechado. Passe o mouse pra ver o repositório e o título; clique pra abrir no GitHub. Quando o último aberto faz merge e o parça está parado, o parça [fica resolvido sozinho](/docs/inbox/#settled-by-a-merge).

Nas respostas de um parça, `#880` e `owner/repo#880` abrem no GitHub, no repositório do último pull request que aquele parça (ou os ajudantes, o pai ou o workspace dele) vinculou.

## Merges {#merges}

Parças nunca fazem merge. No [time de código](/docs/coding-team/), o review pede com um cartão de merge, e o ttyl só faz squash merge quando você clica em **Squash and merge**, usando o login do GitHub do perfil.
