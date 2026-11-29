-- Sets ttyl.nvim up with the defaults unless your config called
-- require('ttyl').setup{} itself.
if vim.g.loaded_ttyl then
  return
end
vim.g.loaded_ttyl = true

vim.api.nvim_create_autocmd('VimEnter', {
  once = true,
  callback = function()
    local ttyl = require('ttyl')
    if not ttyl.did_setup then
      ttyl.setup()
    end
  end,
})
