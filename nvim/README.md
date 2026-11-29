# ttyl.nvim

Ask your ttyl mates about code from Neovim. Select lines, press `ga`, type a question; the reply opens in a float and its first line stays on the code as a note.

```lua
-- lazy.nvim
{ dir = '~/code/ttyl/nvim', config = function() require('ttyl').setup({ mate = 'eng' }) end }
```

Needs Neovim 0.9+ and the `ttyl` CLI on your PATH with ttyld running (the app starts it). `:checkhealth ttyl` checks both. Full guide: [docs/neovim](https://ttyl.sh/docs/neovim/), or `:help ttyl`.

| | |
| --- | --- |
| `ga{motion}`, `gaa`, visual `ga` | ask about those lines |
| `:[range]Ttyl [@mate] question` | ask, optionally naming a mate |
| `:TtylMates` | pick the default mate |
| `:TtylLog [mate]` | last 20 messages |
| `:TtylClear` | remove notes |
| `require('ttyl').statusline()` | `ttyl ●1 !2 ○3` for your statusline |

Tests: `nvim --headless -u NONE -l nvim/tests/smoke.lua` (uses a stub `ttyl`). Set `TTYL_CMD=$(which ttyl) TTYL_MATE=eng` to run the same checks against a real ttyld and mate.
