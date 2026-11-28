---
title: Neovim
description: ttyl.nvim asks your mates about the code under your cursor from Neovim, shows the reply in a float and leaves a note on the lines.
---

ttyl.nvim lets you talk to your mates without leaving Neovim. Select some lines, press `ga`, type a question, and the mate's answer opens in a float. Its first line stays on the code as a note. Mates are the same ones you see in the app, so the conversation shows up there too.

It talks to ttyld through the [`ttyl` CLI](/docs/cli/), so the app (or `ttyld`) has to be running. It needs Neovim 0.9 or newer.

## Install

The plugin lives in the `nvim/` folder of the ttyl repository. With [lazy.nvim](https://github.com/folke/lazy.nvim), point it at a checkout:

```lua
{
  dir = '~/code/ttyl/nvim',
  config = function()
    require('ttyl').setup({
      mate = 'eng',      -- who to ask when you don't name anyone
    })
  end,
}
```

Without a plugin manager, add the folder to your runtime path: `vim.opt.rtp:append('~/code/ttyl/nvim')`. It sets itself up with the defaults unless your config calls `setup` itself. Run `:checkhealth ttyl` to see that it can reach ttyld.

## Asking

| Keys or command | What it does |
| --- | --- |
| `ga{motion}` | Ask about the lines the motion covers: `gaip` is the paragraph, `ga5j` the next five lines |
| `gaa` | Ask about the current line |
| `ga` in visual mode | Ask about the selection |
| `:Ttyl @eng question` | Ask a mate by name or number. With a range (`:'<,'>Ttyl …`) the lines go along |
| `:TtylMates` | Pick which mate you ask from now on |
| `:TtylLog [mate]` | The mate's last 20 messages |
| `:TtylClear` | Remove ttyl's notes from the buffer |

The mate gets the file's path relative to your working directory, the line numbers and the lines themselves, plus your question. Nothing else from your editor goes along. A name nobody has yet starts a new mate with that name.

While a mate works, the lines show `◆ #2 eng is looking…`. If it needs your approval for something, answer it in the app or with `ttyl approvals`.

## Statusline

`require('ttyl').statusline()` returns something like `ttyl ●1 !2 ○3`: `●` running, `!` asking you, `✗` stopped with an error, `○` waiting. It refreshes every five seconds. For lualine:

```lua
sections = { lualine_x = { function() return require('ttyl').statusline() end } }
```

`require('ttyl').status()` gives the raw list (number, name, status, note) if you'd rather draw it yourself.

## Options

```lua
require('ttyl').setup({
  cmd = 'ttyl',          -- or a full path, or a list like { 'ttyl', '--socket', '/path' }
  mate = nil,            -- default mate: a number or a name
  keymaps = true,        -- map ga, gaa and visual ga
  operator = 'ga',       -- the operator key
  virtual_text = true,   -- leave the reply's first line on the code
  poll = 5000,           -- statusline refresh in ms; 0 turns it off
  timeout = 900,         -- seconds to wait for a reply
  float = { border = 'rounded', max_width = 90, max_height = 30 },
})
```

`ga` replaces Vim's built-in `ga` (show the character code). Set `operator = '<leader>a'` to keep it.
