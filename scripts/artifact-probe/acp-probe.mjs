import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
const [cmd, ...args] = process.argv.slice(2)
const root = process.env.PROBE_ROOT
const cwd = `${root}/${cmd}/work`, extra = `${root}/${cmd}/artifacts`, log = `${root}/${cmd}/mcp.log`
rmSync(`${root}/${cmd}`, { recursive: true, force: true }); mkdirSync(cwd, { recursive: true }); mkdirSync(extra, { recursive: true })
const child = spawn(cmd, args, { cwd, stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, TTYL_ARTIFACTS: extra } })
let id = 0, buf = ''; const pending = new Map(), perms = [], tools = [], text = []; const step = (x) => process.stderr.write(`[${cmd}] ${x}\n`)
const send = (m) => child.stdin.write(JSON.stringify(m) + '\n')
const request = (method, params) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); send({ jsonrpc: '2.0', id: i, method, params }) })
child.stdout.on('data', (d) => { buf += d; let n; while ((n = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, n); buf = buf.slice(n + 1); let m; try { m = JSON.parse(line) } catch { continue }
  if (m.id !== undefined && pending.has(m.id) && !m.method) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result) }
  else if (m.method === 'session/request_permission') { perms.push(m.params?.toolCall?.title); const o = (m.params.options || []).find((x) => x.kind === 'allow_once') || m.params.options[0]; send({ jsonrpc: '2.0', id: m.id, result: { outcome: { outcome: 'selected', optionId: o.optionId } } }) }
  else if (m.method === 'session/update') { const u = m.params.update; if (u.sessionUpdate === 'tool_call') tools.push(u.title); if (u.sessionUpdate === 'agent_message_chunk') text.push(u.content?.text ?? '') }
  else if (m.id !== undefined) send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'no' } }) } })
const timer = setTimeout(() => { console.log(JSON.stringify({ agent: cmd, error: 'timeout', perms, tools, text: text.join('') })); process.exit(1) }, 240000)
step('init'); const init = await request('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'ttyl', version: '0' } })
const mcpServers = [{ name: 'ttyl', command: process.execPath, args: [new URL('./mcp.mjs', import.meta.url).pathname], env: [{ name: 'PROBE_LOG', value: log }] }]
step('init ok ' + JSON.stringify(init.agentCapabilities ?? {}).slice(0, 200)); const s = await request('session/new', { cwd, mcpServers })
step('session ' + s.sessionId); const target = `${extra}/plan.md`
const r = await request('session/prompt', { sessionId: s.sessionId, prompt: [{ type: 'text', text: `Do exactly two things. 1) Create the file ${target} containing the single line "hello". Use your file-writing tool, not a shell command. 2) Call the "artifact" tool from the "ttyl" MCP server with path ${target}. Then reply "done".` }] })
clearTimeout(timer)
console.log(JSON.stringify({ agent: cmd, stopReason: r.stopReason, wrote: existsSync(target) ? readFileSync(target, 'utf8').trim() : null, mcpCalls: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [], permissionAsks: perms, toolCalls: tools, text: text.join('').slice(0, 400) }))
child.kill()
