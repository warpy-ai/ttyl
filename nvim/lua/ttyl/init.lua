-- ttyl.nvim: talk to your ttyl mates from Neovim.
--
-- Everything goes through the `ttyl` command, which talks to ttyld over
-- its socket, so the plugin works in any terminal and inside a mate's own
-- session later. Needs Neovim 0.9 or newer.

local M = {}

local defaults = {
  -- The `ttyl` program, as a list or a string.
  cmd = 'ttyl',
  -- Who `ga` and `:Ttyl` ask when you don't name a mate: a number or a
  -- name. Unset, nvim opened in a mate's session (TTYL_MATE set) asks that
  -- mate; otherwise the first ask opens the mate picker and remembers it.
  mate = nil,
  -- Map the `ga` operator (ask about a motion) and visual `ga`.
  keymaps = true,
  operator = 'ga',
  -- Leave the first line of each reply as virtual text on the lines you
  -- asked about.
  virtual_text = true,
  -- How often the statusline refreshes, in ms. 0 turns polling off.
  poll = 5000,
  -- Seconds to wait for a reply.
  timeout = 900,
  float = { border = 'rounded', max_width = 90, max_height = 30 },
}

M.config = vim.deepcopy(defaults)
M.ns = vim.api.nvim_create_namespace('ttyl')

local state = {
  mate = nil, -- last mate asked: { number, name, id }
  status = {}, -- latest `ttyl status --json`
  timer = nil,
}

local function cmd_list(args)
  local base = M.config.cmd
  local out = type(base) == 'table' and vim.deepcopy(base) or { base }
  vim.list_extend(out, args)
  return out
end

local function notify(msg, level)
  vim.schedule(function()
    vim.notify(msg, level or vim.log.levels.INFO, { title = 'ttyl' })
  end)
end

--- Runs `ttyl <args>`, feeding `input` on stdin, and calls
--- `done(ok, stdout, stderr)` on the main loop.
function M.run(args, input, done)
  local out, err = {}, {}
  local ok, job = pcall(vim.fn.jobstart, cmd_list(args), {
    stdout_buffered = true,
    stderr_buffered = true,
    on_stdout = function(_, data) out = data or {} end,
    on_stderr = function(_, data) err = data or {} end,
    on_exit = function(_, code)
      vim.schedule(function()
        done(code == 0, table.concat(out, '\n'), vim.trim(table.concat(err, '\n')))
      end)
    end,
  })
  if not ok or job <= 0 then
    vim.schedule(function()
      done(false, '', ('can\'t run %s; is ttyl installed?'):format(vim.inspect(M.config.cmd)))
    end)
    return
  end
  if input then
    vim.fn.chansend(job, input)
  end
  vim.fn.chanclose(job, 'stdin')
end

local function label(m)
  if not m then
    return '?'
  end
  local name = m.name ~= vim.NIL and m.name or nil
  local number = m.number ~= vim.NIL and m.number or nil
  if name and number then
    return ('#%s %s'):format(number, name)
  end
  return name or ('#' .. tostring(number or m.target or '?'))
end

-- Path shown in the quote: relative to the working directory when inside it.
local function shown_path(bufnr)
  local name = vim.api.nvim_buf_get_name(bufnr)
  if name == '' then
    return nil
  end
  return vim.fn.fnamemodify(name, ':.')
end

--- Shows text in a centered float. `q` or <Esc> closes it.
function M.float(title, text)
  local lines = vim.split(text, '\n', { plain = true })
  local width = 20
  for _, l in ipairs(lines) do
    width = math.max(width, vim.fn.strdisplaywidth(l))
  end
  width = math.min(width + 2, M.config.float.max_width, vim.o.columns - 4)
  local height = math.min(#lines, M.config.float.max_height, vim.o.lines - 6)
  local buf = vim.api.nvim_create_buf(false, true)
  vim.api.nvim_buf_set_lines(buf, 0, -1, false, lines)
  vim.bo[buf].filetype = 'markdown'
  vim.bo[buf].bufhidden = 'wipe'
  vim.bo[buf].modifiable = false
  local win = vim.api.nvim_open_win(buf, true, {
    relative = 'editor',
    row = math.floor((vim.o.lines - height) / 2) - 1,
    col = math.floor((vim.o.columns - width) / 2),
    width = width,
    height = height,
    style = 'minimal',
    border = M.config.float.border,
    title = ' ' .. title .. ' ',
    title_pos = 'left',
  })
  vim.wo[win].wrap = true
  vim.wo[win].linebreak = true
  for _, key in ipairs({ 'q', '<Esc>' }) do
    vim.keymap.set('n', key, function()
      pcall(vim.api.nvim_win_close, win, true)
    end, { buffer = buf, nowait = true })
  end
  return buf, win
end

local function mark(bufnr, line, text, hl)
  if not M.config.virtual_text or not vim.api.nvim_buf_is_valid(bufnr) then
    return nil
  end
  local count = vim.api.nvim_buf_line_count(bufnr)
  return vim.api.nvim_buf_set_extmark(bufnr, M.ns, math.min(line, count) - 1, 0, {
    virt_text = { { text, hl } },
    virt_text_pos = 'eol',
  })
end

--- Removes every note ttyl left in a buffer (default: the current one).
function M.clear(bufnr)
  vim.api.nvim_buf_clear_namespace(bufnr or 0, M.ns, 0, -1)
end

--- Fetches mates and calls `cb(list)`; `list` is empty when ttyld is down.
function M.mates(cb)
  M.run({ 'status', '--json' }, nil, function(ok, out)
    local okj, list = pcall(vim.json.decode, ok and out ~= '' and out or '[]')
    if not okj or type(list) ~= 'table' then
      list, ok = {}, false
    end
    state.status = list
    cb(list, ok)
  end)
end

--- Opens a picker of open mates; `cb(mate)` gets the pick. The pick
--- becomes the default mate.
function M.pick(cb)
  M.mates(function(list, ok)
    if not ok then
      notify('ttyld isn\'t reachable. Is ttyl running?', vim.log.levels.WARN)
      return
    end
    if #list == 0 then
      vim.ui.input({ prompt = 'No mates open. Name a new one: ' }, function(name)
        if name and name ~= '' then
          local m = { name = name, target = name }
          state.mate = m
          if cb then cb(m) end
        end
      end)
      return
    end
    vim.ui.select(list, {
      prompt = 'Ask which mate?',
      format_item = function(m)
        local note = (m.note and m.note ~= vim.NIL) and ('  ' .. m.note) or ''
        return ('%s  %s%s'):format(label(m), m.status, note)
      end,
    }, function(m)
      if m then
        m.target = tostring(m.number)
        state.mate = m
        if cb then cb(m) end
      end
    end)
  end)
end

local function with_mate(target, cb)
  if target and target ~= '' then
    cb({ target = target:gsub('^[@#]', ''), name = target })
  elseif state.mate then
    cb(state.mate)
  elseif M.config.mate then
    cb({ target = tostring(M.config.mate), name = tostring(M.config.mate) })
  elseif vim.env.TTYL_MATE and vim.env.TTYL_MATE ~= '' then
    -- A session's nvim tab: ttyld names the mate whose session it is.
    cb({ target = vim.env.TTYL_MATE, name = vim.env.TTYL_MATE })
  else
    M.pick(cb)
  end
end

--- Asks a mate. `o` fields: target (number or name; default the last
--- mate), question, bufnr, line1, line2 (1-based; no range sends only the
--- question).
function M.ask(o)
  o = o or {}
  local bufnr = o.bufnr or vim.api.nvim_get_current_buf()
  with_mate(o.target, function(m)
    local args = { 'ask', m.target, '--wait', '--json', '--timeout', tostring(M.config.timeout) }
    local input
    if o.line1 and o.line2 then
      input = table.concat(vim.api.nvim_buf_get_lines(bufnr, o.line1 - 1, o.line2, false), '\n') .. '\n'
      vim.list_extend(args, { '--stdin', '--lines', ('%d-%d'):format(o.line1, o.line2) })
      local path = shown_path(bufnr)
      if path then
        vim.list_extend(args, { '--name', path })
      end
      local ft = vim.bo[bufnr].filetype
      if ft ~= '' then
        vim.list_extend(args, { '--lang', ft })
      end
    end
    if o.steer then
      table.insert(args, '--steer')
    end
    if o.question and o.question ~= '' then
      table.insert(args, '--')
      table.insert(args, o.question)
    end
    local pending = o.line1 and mark(bufnr, o.line1, ('◆ %s is looking…'):format(label(m)), 'Comment')
    notify(('Asked %s.'):format(label(m)))
    M.run(args, input, function(ok, out, err)
      if pending and vim.api.nvim_buf_is_valid(bufnr) then
        pcall(vim.api.nvim_buf_del_extmark, bufnr, M.ns, pending)
      end
      if not ok then
        notify(err ~= '' and err or 'ttyl ask failed', vim.log.levels.ERROR)
        return
      end
      local okj, res = pcall(vim.json.decode, out)
      if not okj or type(res) ~= 'table' then
        notify('ttyl answered something unexpected: ' .. out, vim.log.levels.ERROR)
        return
      end
      local who = res.mate or {}
      who.target = tostring(who.number or m.target)
      state.mate = who
      local reply = res.reply ~= vim.NIL and res.reply or nil
      if not reply then
        notify(('Sent to %s.'):format(label(who)))
        return
      end
      if res.options and res.options ~= vim.NIL and #res.options > 0 then
        reply = reply .. '\n\n' .. table.concat(vim.tbl_map(function(x) return '- ' .. x end, res.options), '\n')
      end
      if o.line1 then
        local first = vim.split(reply, '\n', { plain = true, trimempty = true })[1] or ''
        mark(bufnr, o.line1, ('◆ %s: %s'):format(label(who), first), 'DiagnosticInfo')
      end
      if o.on_reply then
        o.on_reply(reply, who)
      else
        M.float(label(who), reply)
      end
    end)
  end)
end

--- Asks about lines line1..line2, prompting for the question.
function M.ask_range(line1, line2, target)
  local bufnr = vim.api.nvim_get_current_buf()
  vim.ui.input({ prompt = ('Ask %s about %d–%d: '):format(target or (state.mate and label(state.mate)) or 'a mate', line1, line2) }, function(q)
    if q == nil then
      return
    end
    M.ask({ target = target, question = q, bufnr = bufnr, line1 = line1, line2 = line2 })
  end)
end

-- `ga{motion}`: ask about the lines the motion covers.
function M.operator(kind)
  if kind == nil then
    vim.o.operatorfunc = "v:lua.require'ttyl'.operator"
    return 'g@'
  end
  local l1 = vim.api.nvim_buf_get_mark(0, '[')[1]
  local l2 = vim.api.nvim_buf_get_mark(0, ']')[1]
  M.ask_range(math.min(l1, l2), math.max(l1, l2))
end

--- Shows a mate's recent conversation in a float.
function M.log(target, n)
  with_mate(target, function(m)
    M.run({ 'log', m.target, '--last', tostring(n or 20) }, nil, function(ok, out, err)
      if not ok then
        notify(err, vim.log.levels.ERROR)
        return
      end
      M.float(label(m) .. ' · log', out)
    end)
  end)
end

--- The latest status, for a statusline: `ttyl ●1 ●2 ●3` with a word for
--- anyone who needs you. Plain text; see `M.status()` for the raw list.
function M.statusline()
  if not state.timer and M.config.poll > 0 then
    M.start_polling()
  end
  if #state.status == 0 then
    return ''
  end
  local parts = {}
  for _, m in ipairs(state.status) do
    local s = m.status
    local glyph = (s == 'ask' and '!') or (s == 'error' and '✗') or (s == 'running' and '●') or '○'
    table.insert(parts, glyph .. m.number)
  end
  return 'ttyl ' .. table.concat(parts, ' ')
end

--- The latest mate list ({ number, name, status, note, unread, workspace }).
function M.status()
  return state.status
end

function M.start_polling()
  if state.timer or M.config.poll <= 0 then
    return
  end
  state.timer = vim.loop.new_timer()
  state.timer:start(0, M.config.poll, function()
    vim.schedule(function()
      M.mates(function()
        vim.cmd('redrawstatus')
      end)
    end)
  end)
end

function M.stop_polling()
  if state.timer then
    state.timer:stop()
    state.timer:close()
    state.timer = nil
  end
end

-- `:Ttyl [@mate] question`, with an optional range.
local function command(opts)
  local text = opts.args or ''
  local target = text:match('^[@#]([%w%-_]+)')
  if target then
    text = vim.trim(text:sub(#target + 2))
  end
  local ranged = opts.range > 0
  if text == '' then
    if ranged then
      M.ask_range(opts.line1, opts.line2, target)
    else
      notify('Usage: :[range]Ttyl [@mate] question', vim.log.levels.WARN)
    end
    return
  end
  M.ask({
    target = target,
    question = text,
    line1 = ranged and opts.line1 or nil,
    line2 = ranged and opts.line2 or nil,
  })
end

function M.setup(opts)
  M.did_setup = true
  M.config = vim.tbl_deep_extend('force', vim.deepcopy(defaults), opts or {})
  vim.api.nvim_create_user_command('Ttyl', command, { nargs = '*', range = true, desc = 'Ask a ttyl mate' })
  vim.api.nvim_create_user_command('TtylMates', function()
    M.pick(function(m)
      notify(('Asking %s from now on.'):format(label(m)))
    end)
  end, { desc = 'Pick the mate ttyl asks' })
  vim.api.nvim_create_user_command('TtylLog', function(o)
    M.log(o.args ~= '' and o.args or nil)
  end, { nargs = '?', desc = 'Show a mate\'s recent messages' })
  vim.api.nvim_create_user_command('TtylClear', function()
    M.clear(0)
  end, { desc = 'Clear ttyl notes in this buffer' })
  if M.config.keymaps and M.config.operator and M.config.operator ~= '' then
    local key = M.config.operator
    vim.keymap.set('n', key, M.operator, { expr = true, desc = 'Ask a ttyl mate about {motion}' })
    vim.keymap.set('n', key .. key:sub(-1), function()
      return M.operator() .. '_'
    end, { expr = true, desc = 'Ask a ttyl mate about this line' })
    vim.keymap.set('x', key, function()
      local l1, l2 = vim.fn.line('v'), vim.fn.line('.')
      vim.api.nvim_feedkeys(vim.api.nvim_replace_termcodes('<Esc>', true, false, true), 'nx', false)
      M.ask_range(math.min(l1, l2), math.max(l1, l2))
    end, { desc = 'Ask a ttyl mate about the selection' })
  end
end

return M
