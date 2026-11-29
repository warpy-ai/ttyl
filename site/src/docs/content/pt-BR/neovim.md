---
title: Neovim
description: O ttyl.nvim pergunta pros seus parças sobre o código no cursor direto do Neovim, mostra a resposta numa janela flutuante e deixa uma nota nas linhas.
---

O ttyl.nvim deixa você falar com seus parças sem sair do Neovim. Selecione umas linhas, aperte `ga`, digite a pergunta e a resposta do parça abre numa janela flutuante. A primeira linha fica no código como nota. Os parças são os mesmos que você vê no app, então a conversa aparece lá também.

Ele fala com o ttyld pela [CLI `ttyl`](/docs/cli/), então o app (ou o `ttyld`) precisa estar rodando. Precisa do Neovim 0.9 ou mais novo.

## Instalar {#install}

O plugin fica na pasta `nvim/` do repositório do ttyl. Com o [lazy.nvim](https://github.com/folke/lazy.nvim), aponte pra um checkout:

```lua
{
  dir = '~/code/ttyl/nvim',
  config = function()
    require('ttyl').setup({
      mate = 'eng',      -- pra quem perguntar quando você não diz o nome
    })
  end,
}
```

Sem gerenciador de plugins, adicione a pasta ao runtime path: `vim.opt.rtp:append('~/code/ttyl/nvim')`. Ele se configura com o padrão, a não ser que sua config chame `setup`. Rode `:checkhealth ttyl` pra ver se ele alcança o ttyld.

## Perguntando {#asking}

| Teclas ou comando | O que faz |
| --- | --- |
| `ga{movimento}` | Pergunta sobre as linhas que o movimento cobre: `gaip` é o parágrafo, `ga5j` as próximas cinco linhas |
| `gaa` | Pergunta sobre a linha atual |
| `ga` no modo visual | Pergunta sobre a seleção |
| `:Ttyl @eng pergunta` | Pergunta pra um parça pelo nome ou número. Com um intervalo (`:'<,'>Ttyl …`) as linhas vão junto |
| `:TtylMates` | Escolhe pra quem você pergunta daqui pra frente |
| `:TtylLog [parça]` | As últimas 20 mensagens do parça |
| `:TtylClear` | Tira as notas do ttyl do buffer |

O parça recebe o caminho do arquivo relativo à sua pasta de trabalho, os números das linhas e as próprias linhas, mais a sua pergunta. Nada mais do editor vai junto. Um nome que ninguém tem ainda começa um parça novo com esse nome.

Enquanto o parça trabalha, as linhas mostram `◆ #2 eng is looking…`. Se ele precisar da sua aprovação, responda no app ou com `ttyl approvals`.

## Statusline {#statusline}

`require('ttyl').statusline()` devolve algo como `ttyl ●1 !2 ○3`: `●` rodando, `!` perguntando pra você, `✗` parou com erro, `○` esperando. Atualiza a cada cinco segundos. No lualine:

```lua
sections = { lualine_x = { function() return require('ttyl').statusline() end } }
```

`require('ttyl').status()` dá a lista crua (número, nome, status, nota) se você preferir desenhar do seu jeito.

## Opções {#options}

```lua
require('ttyl').setup({
  cmd = 'ttyl',          -- ou um caminho completo, ou uma lista como { 'ttyl', '--socket', '/caminho' }
  mate = nil,            -- parça padrão: um número ou um nome
  keymaps = true,        -- mapeia ga, gaa e ga no visual
  operator = 'ga',       -- a tecla do operador
  virtual_text = true,   -- deixa a primeira linha da resposta no código
  poll = 5000,           -- atualização da statusline em ms; 0 desliga
  timeout = 900,         -- segundos esperando a resposta
  float = { border = 'rounded', max_width = 90, max_height = 30 },
})
```

`ga` substitui o `ga` nativo do Vim (mostrar o código do caractere). Use `operator = '<leader>a'` pra manter o original.
