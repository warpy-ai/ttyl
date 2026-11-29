-- Headless checks for ttyl.nvim. Run from the repo root:
--   nvim --headless -u NONE -l nvim/tests/smoke.lua
-- TTYL_CMD picks the ttyl program (default: the stub next to this file),
-- so the same file can run against a real ttyld.
local here = vim.fn.fnamemodify(debug.getinfo(1, 'S').source:sub(2), ':p:h')
vim.opt.rtp:prepend(vim.fn.fnamemodify(here, ':h'))
local stub = here .. '/stub-ttyl'
local real = os.getenv('TTYL_CMD')
local log = vim.fn.tempname()
vim.env.TTYL_STUB_LOG = log

local ttyl = require('ttyl')
ttyl.setup({ cmd = real or stub, poll = 0 })

local failed = 0
local function check(name, cond, detail)
  if cond then
    print('ok   ' .. name)
  else
    failed = failed + 1
    print('FAIL ' .. name .. (detail and (': ' .. detail) or ''))
  end
end

-- A buffer with the code to ask about.
local file = vim.fn.tempname() .. '.ts'
vim.fn.writefile({
  'export function findRefs(text: string) {',
  '  const out = []',
  '  for (const m of text.matchAll(/(?:^|\\s)([\\w.-]+\\/[\\w.-]+)?#(\\d+)/g)) {',
  '    out.push(m)',
  '  }',
  '  return out',
  '}',
}, file)
vim.cmd('edit ' .. file)
local buf = vim.api.nvim_get_current_buf()

-- Commands exist.
for _, c in ipairs({ 'Ttyl', 'TtylMates', 'TtylLog', 'TtylClear' }) do
  check(':' .. c .. ' exists', vim.fn.exists(':' .. c) == 2)
end
check('ga is mapped', vim.fn.maparg('ga', 'n') ~= '')

-- Ask about lines 3-5 and wait for the reply.
local reply, who
ttyl.ask({
  target = real and (os.getenv('TTYL_MATE') or 'eng') or 'eng',
  question = real and 'In one sentence: why does this miss (owner/repo#12)? Do not edit files.' or 'why?',
  bufnr = buf, line1 = 3, line2 = 5,
  on_reply = function(r, w) reply, who = r, w end,
})
vim.wait(real and 300000 or 5000, function() return reply ~= nil end, 100)
check('a reply came back', reply ~= nil and #reply > 0, reply)
check('the reply names the mate', who ~= nil and who.number ~= nil)
local marks = vim.api.nvim_buf_get_extmarks(buf, ttyl.ns, 0, -1, { details = true })
check('a note sits on line 3', #marks == 1 and marks[1][2] == 2,
  vim.inspect(vim.tbl_map(function(m) return { m[2], m[4].virt_text } end, marks)))
if not real then
  local sent = table.concat(vim.fn.readfile(log), '\n')
  check('sent the range and file', sent:find('--stdin --lines 3-5', 1, true) ~= nil, sent)
  check('sent the selected code', sent:find('out.push(m)', 1, true) ~= nil and sent:find('return out', 1, true) == nil, sent)
  check('sent the question last', sent:find('-- why?', 1, true) ~= nil, sent)
end

-- The statusline reads `ttyl status`.
local done = false
ttyl.mates(function() done = true end)
vim.wait(5000, function() return done end, 50)
check('statusline lists mates', ttyl.statusline():match('^ttyl ') ~= nil, ttyl.statusline())

ttyl.clear(buf)
check(':TtylClear empties notes', #vim.api.nvim_buf_get_extmarks(buf, ttyl.ns, 0, -1, {}) == 0)

if real and reply then
  print('\nreply from ' .. (who.name or '?') .. ':\n' .. reply)
end
print(failed == 0 and 'all passed' or (failed .. ' failed'))
vim.cmd(failed == 0 and 'qa!' or 'cq!')
