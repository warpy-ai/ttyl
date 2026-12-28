// The demo's Prototypes board: what ttyld's core/prototypes.rs does, with
// one canned page per agent, "drawn" a piece at a time.

import type { ArtifactView, Place, PrototypeRun, PrototypeView, StreamEvent } from './types.ts'

const LOOKS: Record<string, { ground: string; ink: string; accent: string; font: string }> = {
  claude: { ground: '#f4efe6', ink: '#2b211a', accent: '#b5532a', font: 'Georgia, serif' },
  codex: { ground: '#101312', ink: '#e9f1ec', accent: '#5fd3a7', font: 'ui-monospace, Menlo, monospace' },
  cursor: { ground: '#eef1ff', ink: '#171a33', accent: '#4b57e0', font: 'system-ui, sans-serif' },
}

function page(model: string, asked: string[]): string {
  const look = LOOKS[/^(codex|cursor)/.exec(model)?.[0] ?? 'claude']!
  const text = asked.map((a) => a.replace(/[<&]/g, (c) => (c === '<' ? '&lt;' : '&amp;')))
  return `<!doctype html>
<html>
<head>
<title>Corner Cafe</title>
<style>
:root { color-scheme: light; }
body { margin: 0; min-height: 100vh; background: ${look.ground}; color: ${look.ink}; font: 18px/1.5 ${look.font}; }
header { display: flex; justify-content: space-between; padding: 28px 6vw; }
main { padding: 8vh 6vw; }
h1 { font-size: clamp(40px, 7vw, 92px); line-height: 1; margin: 0 0 24px; font-weight: 500; }
button { font: inherit; border: 0; border-radius: 999px; padding: 12px 24px; background: ${look.accent}; color: ${look.ground}; }
li { margin: 6px 0; }
</style>
</head>
<body>
<header><b>Corner Cafe</b><span>7 am to 4 pm</span></header>
<main>
<h1>Coffee, two doors from the station.</h1>
<p>Order now and it is on the counter when you walk in.</p>
<p><button onclick="this.textContent = 'Ready at ' + new Date(Date.now() + 6e5).toTimeString().slice(0, 5)">Order a flat white</button></p>
<ul>${text.map((a) => `\n<li>${a}</li>`).join('')}
</ul>
</main>
</body>
</html>
`
}

export function demoPrototypes(opts: { emit(ev: StreamEvent): void; seeded: boolean; pageOf(id: string): { view: ArtifactView; text: string } | undefined }) {
  const all = new Map<string, PrototypeView>()
  const pages = new Map<string, Map<number, string>>()
  const timers = new Map<string, ReturnType<typeof setInterval>>()
  let n = 0
  const id = (kind: string) => `${kind}_demo${++n}`
  const show = (p: PrototypeView) => {
    const view = structuredClone(p)
    opts.emit({ type: 'prototype', prototype: view })
    return structuredClone(view)
  }
  const get = (pid: string) => {
    const p = all.get(pid)
    if (!p) throw new Error('no such prototype')
    return p
  }

  function keep(p: PrototypeView, text: string): number {
    const now = Date.now()
    const a = (p.artifact ??= { id: id('a'), mate_id: '', workspace_id: p.workspace_id, title: p.title, kind: 'page', name: 'prototype.html', latest: 0, created_at: now, updated_at: now, versions: [], grants: [] })
    const v = a.latest + 1
    p.artifact = { ...a, latest: v, updated_at: now, versions: [...a.versions, { n: v, size: text.length, created_at: now }] }
    pages.set(a.id, (pages.get(a.id) ?? new Map()).set(v, text))
    return v
  }
  function finish(p: PrototypeView, run: PrototypeRun, text: string) {
    p.title = p.artifact ? p.title : 'Corner Cafe'
    Object.assign(run, { state: 'done', version: keep(p, text), ended_at: Date.now() })
  }
  function start(p: PrototypeView, model: string, prompt: string, base?: number): PrototypeRun {
    const run: PrototypeRun = { id: id('r'), model, prompt, base, state: 'thinking', created_at: Date.now() }
    p.runs = [...p.runs, run]
    const text = page(model, p.runs.map((r) => r.prompt))
    let at = -6
    timers.set(
      p.id,
      setInterval(() => {
        if (++at < 0) return
        if (run.state === 'thinking') {
          run.state = 'writing'
          show(p)
        }
        const from = at * 90
        if (from < text.length) return opts.emit({ type: 'prototype_draft', id: p.id, run: run.id, at: from, append: text.slice(from, from + 90) })
        clearInterval(timers.get(p.id))
        finish(p, run, text)
        show(p)
      }, 200),
    )
    return run
  }
  function add(workspace: number, place: Place, title: string): PrototypeView {
    const right = [...all.values()].filter((p) => p.workspace_id === workspace)
    const x = right.length ? Math.max(place.x, ...right.map((p) => p.x + p.w + 80)) : place.x
    const p: PrototypeView = { id: id('p'), workspace_id: workspace, title, ...place, x, runs: [], created_at: Date.now() }
    all.set(p.id, p)
    return p
  }

  if (opts.seeded) {
    const place = { x: 0, y: 0, w: 1280, h: 800 }
    for (const model of ['opus', 'codex', 'cursor']) {
      const p = add(1, place, 'Corner Cafe')
      const runs = model === 'opus' ? ['A landing page for a cafe by the station', 'Say when an order is ready'] : ['A landing page for a cafe by the station']
      runs.forEach((prompt, i) => {
        const run: PrototypeRun = { id: id('r'), model: i ? 'codex' : model, prompt, base: i || undefined, state: 'thinking', created_at: Date.now() }
        p.runs.push(run)
        finish(p, run, page(run.model, runs.slice(0, i + 1)))
      })
    }
  }

  return {
    page: (aid: string, version: number) => pages.get(aid)?.get(version),
    api(method: string, path: string, rid: string | undefined, sub: string | undefined, body: unknown): unknown {
      if (!rid) {
        if (method === 'GET') {
          const ws = Number(new URLSearchParams(path.split('?')[1] ?? '').get('workspace'))
          return structuredClone([...all.values()].filter((p) => p.workspace_id === ws))
        }
        const b = body as { workspace: number; prompt: string; models: string[]; place?: Place }
        return b.models.map((m) => {
          const p = add(b.workspace, b.place ?? { x: 0, y: 0, w: 1280, h: 800 }, b.prompt.slice(0, 40))
          start(p, m, b.prompt)
          return show(p)
        })
      }
      if (rid === 'pin') {
        const b = body as { workspace: number; artifact: string }
        const a = opts.pageOf(b.artifact)
        if (!a) throw new Error('no such artifact')
        const p = add(b.workspace, { x: 0, y: 0, w: 1280, h: 800 }, a.view.title)
        p.artifact = { ...a.view }
        pages.set(a.view.id, new Map([[a.view.latest, a.text]]))
        return show(p)
      }
      const p = get(rid)
      if (method === 'DELETE') {
        clearInterval(timers.get(p.id))
        all.delete(p.id)
        opts.emit({ type: 'prototype_removed', id: p.id, workspace: p.workspace_id })
        return {}
      }
      if (method === 'PATCH') {
        const b = body as { title?: string; place?: Place }
        Object.assign(p, b.place, b.title ? { title: b.title } : {})
        return show(p)
      }
      const b = body as { prompt: string; model: string; version?: number }
      const last = p.runs.at(-1)
      if (sub === 'change') start(p, b.model, b.prompt, p.artifact ? (b.version ?? p.artifact.latest) : undefined)
      if (sub === 'stop' && last) {
        clearInterval(timers.get(p.id))
        Object.assign(last, { state: 'stopped', ended_at: Date.now() })
      }
      if (sub === 'restore' && p.artifact) {
        const run = p.runs.find((r) => r.version === b.version)
        const version = keep(p, pages.get(p.artifact.id)!.get(b.version!)!)
        if (run) p.runs = [...p.runs, { ...run, id: id('r'), version }]
      }
      if (sub === 'copy' && p.artifact) {
        const q = add(p.workspace_id, { x: p.x, y: p.y, w: p.w, h: p.h }, p.title)
        const from = b.version ?? p.artifact.latest
        const run = p.runs.find((r) => r.version === from)
        const version = keep(q, pages.get(p.artifact.id)!.get(from)!)
        if (run) q.runs = [{ ...run, id: id('r'), base: undefined, version }]
        return show(q)
      }
      return show(p)
    },
  }
}
