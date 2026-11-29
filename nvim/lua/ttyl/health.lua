-- :checkhealth ttyl
local M = {}

function M.check()
  local h = vim.health
  h.start('ttyl')
  if vim.fn.has('nvim-0.9') == 0 then
    h.error('ttyl.nvim needs Neovim 0.9 or newer')
  end
  local cmd = require('ttyl').config.cmd
  local exe = type(cmd) == 'table' and cmd[1] or cmd
  if vim.fn.executable(exe) == 0 then
    h.error(('`%s` is not on your PATH'):format(exe), {
      'Install the ttyl app, or point setup{ cmd = ... } at the ttyl binary.',
    })
    return
  end
  h.ok(('found `%s`'):format(vim.fn.exepath(exe)))
  local out = vim.fn.system({ exe, 'status', '--json' })
  if vim.v.shell_error ~= 0 then
    h.warn('ttyld is not reachable: ' .. vim.trim(out), { 'Open the ttyl app, or run `ttyl doctor`.' })
  else
    local ok, list = pcall(vim.json.decode, out)
    h.ok(('ttyld is running, %d mate(s) open'):format(ok and #list or 0))
  end
end

return M
