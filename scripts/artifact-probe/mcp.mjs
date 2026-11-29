import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
const log = process.env.PROBE_LOG
const send = (m) => process.stdout.write(JSON.stringify(m) + '\n')
createInterface({ input: process.stdin }).on('line', (line) => {
  let m; try { m = JSON.parse(line) } catch { return }
  if (m.method === 'initialize') send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'ttyl', version: '0' } } })
  else if (m.method === 'tools/list') send({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'artifact', description: 'Publish a file as an artifact.', inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } }] } })
  else if (m.method === 'tools/call') { appendFileSync(log, JSON.stringify(m.params) + '\n'); send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'published v1' }] } }) }
  else if (m.id !== undefined) send({ jsonrpc: '2.0', id: m.id, result: {} })
})
