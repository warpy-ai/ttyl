import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
const [bin, variant] = process.argv.slice(2)
const root = `${process.env.PROBE_ROOT}/codex-${variant}`
const cwd = `${root}/work`, extra = `${root}/artifacts`, log = `${root}/mcp.log`
rmSync(root, { recursive: true, force: true }); mkdirSync(cwd, { recursive: true }); mkdirSync(extra, { recursive: true })
const child = spawn(bin, ['app-server'], { cwd, stdio: ['pipe', 'pipe', 'pipe'] })
child.stderr.on('data', () => {})
let id = 0, buf = '', done; const pending = new Map(), asks = [], items = [], text = []
const finished = new Promise((r) => (done = r))
const send = (m) => child.stdin.write(JSON.stringify(m) + '\n')
const request = (method, params) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); send({ id: i, method, params }) })
child.stdout.on('data', (d) => { buf += d; let n; while ((n = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, n); buf = buf.slice(n + 1); let m; try { m = JSON.parse(line) } catch { continue }
  if (m.id !== undefined && !m.method) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p?.rej(new Error(JSON.stringify(m.error))) : p?.res(m.result); continue }
  if (m.id !== undefined && m.method) { asks.push(m.method)
    if (m.method.includes('elicitation')) send({ id: m.id, result: { action: 'accept', content: {} } })
    else send({ id: m.id, result: { decision: 'decline' } }); continue }
  if (m.method === 'item/completed') { const it = m.params.item; if (it.type === 'agentMessage') text.push(it.text); else items.push(`${it.type}${it.status ? ':' + it.status : ''}${it.server ? ' ' + it.server + '/' + it.tool : ''}`) }
  if (m.method === 'turn/completed') done(m.params) } })
const timer = setTimeout(() => { console.log(JSON.stringify({ variant, error: 'timeout', asks, items })); process.exit(1) }, 300000)
await request('initialize', { clientInfo: { name: 'ttyl', title: 'ttyl', version: '0' } })
send({ method: 'initialized' })
const mcp = { ttyl: { command: process.execPath, args: [new URL('./mcp.mjs', import.meta.url).pathname], env: { PROBE_LOG: log } } }
const writableRoots = variant === 'roots' ? [extra] : []
const t = await request('thread/start', { cwd, approvalPolicy: 'on-request', sandbox: 'workspace-write', config: { mcp_servers: mcp } })
const target = `${extra}/plan.md`
await request('turn/start', { threadId: t.thread.id, approvalPolicy: 'on-request', sandboxPolicy: { type: 'workspaceWrite', writableRoots, networkAccess: false },
  input: [{ type: 'text', text: `Do exactly two things. 1) Create the file ${target} containing the single line "hello". 2) Call the "artifact" tool from the "ttyl" MCP server with path ${target}. If a step fails, say why. Then reply "done".` }] })
const r = await finished; clearTimeout(timer)
console.log(JSON.stringify({ variant, status: r.turn?.status, wrote: existsSync(target) ? readFileSync(target, 'utf8').trim() : null, mcpCalls: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').length : 0, asks, items, text: text.join(' ').slice(0, 300) }))
child.kill()
