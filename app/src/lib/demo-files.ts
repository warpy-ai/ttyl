// The Files surface in the browser demo (#1088): a small project per mate,
// answered the way ttyld's tree routes answer (#1085), so the panel can be
// previewed and tested without ttyld. Each mate sees only its own roots.

import type { FileRead, TreeEntry, TreeView } from './files.ts'
import { captainOf } from './scope.ts'
import type { StudioGame, StudioView } from './studio.ts'

type Node = string | { [name: string]: Node }

/** A 32×32 gradient PNG, the demo's image file. */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAEo0lEQVR42hXOIQuGBgIA0P2cpUsmk8lkMskFw5ALhiELhiELhiELhiELhiELhiELhiELhiHjMAxZMJn8I3fvC6+/L77893//9y8CQiJiElIycgpKKmoaWjp6BkYmZhZWNnYOTi5uHl6++DIXICAkIiYhJSOnoKSipqGlo2dgZGJmYWVj5+Dk4ubhzT+BrwQICImISUjJyCkoqahpaOnoGRiZmFlY2dg5OLm4eXi/+gT+I0BASERMQkpGTkFJRU1DS0fPwMjEzMLKxs7BycXNw/ufT6AUICAkIiYhJSOnoKSipqGlo2dgZGJmYWVj5+Dk4ubhLT+BrwUICImISUjJyCkoqahpaOnoGRiZmFlY2dg5OLm4eXi//gS+ESAgJCImISUjp6CkoqahpaNnYGRiZmFlY+fg5OLm4f3mE6gFCAiJiElIycgpKKmoaWjp6BkYmZhZWNnYOTi5uHl460/gWwECQiJiElIycgpKKmoaWjp6BkYmZhZWNnYOTi5uHt5vP4HvBAgIiYhJSMnIKSipqGlo6egZGJmYWVjZ2Dk4ubh5eL/7BFoBAkIiYhJSMnIKSipqGlo6egZGJmYWVjZ2Dk4ubh7e9hP4XoCAkIiYhJSMnIKSipqGlo6egZGJmYWVjZ2Dk4ubh/f7T+AHAQJCImISUjJyCkoqahpaOnoGRiZmFlY2dg5OLm4e3h8+gV6AgJCImISUjJyCkoqahpaOnoGRiZmFlY2dg5OLm4e3/wR+FCAgJCImISUjp6CkoqahpaNnYGRiZmFlY+fg5OLm4f3xE/hJgICQiJiElIycgpKKmoaWjp6BkYmZhZWNnYOTi5uH96dPYBQgICQiJiElI6egpKKmoaWjZ2BkYmZhZWPn4OTi5uEdP4GfBQgIiYhJSMnIKSipqGlo6egZGJmYWVjZ2Dk4ubh5eH/+BH4RICAkIiYhJSOnoKSipqGlo2dgZGJmYWVj5+Dk4ubh/eUTmAUICImISUjJyCkoqahpaOnoGRiZmFlY2dg5OLm4eXjnT+BXAQJCImISUjJyCkoqahpaOnoGRiZmFlY2dg5OLm4e3l8/gd8ECAiJiElIycgpKKmoaWjp6BkYmZhZWNnYOTi5uHl4f/sEVgECQiJiElIycgpKKmoaWjp6BkYmZhZWNnYOTi5uHt71E/hdgICQiJiElIycgpKKmoaWjp6BkYmZhZWNnYOTi5uH9/dP4A8BAkIiYhJSMnIKSipqGlo6egZGJmYWVjZ2Dk4ubh7ePz6BXYCAkIiYhJSMnIKSipqGlo6egZGJmYWVjZ2Dk4ubh3f/BP4UICAkIiYhJSOnoKSipqGlo2dgZGJmYWVj5+Dk4ubh/fMT+EuAgJCImISUjJyCkoqahpaOnoGRiZmFlY2dg5OLm4f3r0/gFCAgJCImISUjp6CkoqahpaNnYGRiZmFlY+fg5OLm4T0/gb8FCAiJiElIycgpKKmoaWjp6BkYmZhZWNnYOTi5uHl4//4E/hEgICQiJiElI6egpKKmoaWjZ2BkYmZhZWPn4OTi5uH95xO4BQgIiYhJSMnIKSipqGlo6egZGJmYWVjZ2Dk4ubh5ePk/1GWQpor1qugAAAAASUVORK5CYII='

const README = `# web

The csv export for the dashboard.

- \`src/export.ts\` writes the rows
- \`src/refs.ts\` finds #N references

Run \`bun test\` before you push.
`

const EXPORT_TS = `import { rows } from './rows.ts'

/** The dashboard's rows as CSV, one per line. */
export function toCsv(head: string[], body: string[][]): string {
  const esc = (c: string) => (/[",\\n]/.test(c) ? \`"\${c.replace(/"/g, '""')}"\` : c)
  return [head, ...body].map((r) => r.map(esc).join(',')).join('\\n')
}

export const exportAll = () => toCsv(['name', 'size'], rows())
`

function project(name: string): Node {
  return {
    '.git': { HEAD: 'ref: refs/heads/main\n' },
    '.env.example': 'PORT=5173\n',
    'README.md': README.replace('# web', `# ${name}`),
    'package.json': `{\n  "name": "${name}",\n  "private": true\n}\n`,
    src: {
      'export.ts': EXPORT_TS,
      'refs.ts': "export const REF = /#(\\d+)/g\n",
      'index.html': '<!doctype html><html><body><h1>Export</h1><p>The csv export.</p></body></html>\n',
      'flow.mmd': 'flowchart LR\n  rows --> toCsv --> file\n',
    },
    assets: { 'logo.png': `\0png:${PNG}`, 'font.woff2': '\0bin' },
    'data.csv': '\0big',
    ...(name === 'web' ? { 'studio.json': JSON.stringify(STUDIO, null, 2) } : {}),
  }
}

const STUDIO = {
  name: 'Pixel Duel',
  items: [
    { id: 'ember', name: 'Ember', kind: 'art', path: 'assets/logo.png', note: 'Fast. Many small hits.' },
    { id: 'design', name: 'Design', kind: 'doc', path: 'README.md' },
    { id: 'flow', name: 'Match flow', kind: 'doc', path: 'src/flow.mmd' },
  ],
  commands: [{ name: 'Test the fighters', run: 'sh check.sh' }],
}

/** The games in a scope's folders, as ttyld reads them from each studio.json. */
export function demoStudio(mate: string): StudioView {
  const games = Object.entries(rootsOf(mate)).flatMap(([root, node]) => {
    const file = typeof node === 'string' ? undefined : node['studio.json']
    if (typeof file !== 'string') return []
    const game = JSON.parse(file) as StudioGame
    return [{ ...game, path: root, abs: `/Users/you/code/${root}`, items: game.items.map((i) => ({ ...i, path: `${root}/${i.path}` })) }]
  })
  return { games }
}

/** Every demo mate works in one folder named for it; c_demo1 in two. */
function rootsOf(mate: string): Record<string, Node> {
  // The Captain sees its workspace's folders.
  if (captainOf(mate) !== null) return { web: project('web'), api: project('api') }
  const name = mate.replace(/^c_/, '')
  if (mate === 'c_demo1') return { web: project('web'), api: project('api') }
  return { [name]: project(name) }
}

const BIG = 3 * 1024 * 1024

function sizeOf(n: Node): number {
  if (typeof n !== 'string') return 0
  if (n === '\0big') return BIG
  if (n.startsWith('\0png:')) return Math.floor((n.length - 5) * 0.75)
  if (n === '\0bin') return 18_432
  return new TextEncoder().encode(n).length
}

function find(roots: Record<string, Node>, path: string): Node | undefined {
  const [root, ...rest] = path.split('/')
  let at: Node | undefined = roots[root!]
  for (const seg of rest) {
    if (at === undefined || typeof at === 'string') return undefined
    at = at[seg]
  }
  return at
}

/** ttyld's refusal for a path outside the mate's folders. */
const refuse = () => {
  throw new Error('403 Forbidden: outside the mate’s folders')
}

function check(path: string) {
  if (path.startsWith('/') || path.split('/').some((s) => s === '..' || s === '')) refuse()
}

export function demoTree(mate: string, path: string): TreeView {
  const roots = rootsOf(mate)
  if (!path) return { roots: Object.keys(roots), path: '', entries: [], more: 0 }
  check(path)
  const at = find(roots, path)
  if (at === undefined) refuse()
  if (typeof at === 'string') throw new Error('not a folder')
  const entries: TreeEntry[] = Object.entries(at as Record<string, Node>)
    .filter(([name]) => !(name === '.git' || path.split('/').includes('.git')))
    .map(([name, n]) => ({ name, dir: typeof n !== 'string', size: sizeOf(n), link: false }))
  return { roots: [], path, entries, more: 0 }
}

export function demoRead(mate: string, path: string): FileRead {
  check(path)
  const at = find(rootsOf(mate), path)
  if (at === undefined || path.split('/').length < 2) refuse()
  if (typeof at !== 'string') throw new Error('not a file')
  const abs = `/Users/you/ttyl/profiles/eng/workspaces/${mate}/${path}`
  const size = sizeOf(at)
  if (at === '\0big') return { path, size, text: 'name,size\n', binary: false, cut: true, mime: 'text/csv', abs }
  if (at.startsWith('\0png:')) return { path, size, text: null, binary: true, cut: false, mime: 'image/png', data: at.slice(5), abs }
  if (at.startsWith('\0')) return { path, size, text: null, binary: true, cut: false, mime: 'font/woff2', abs }
  return { path, size, text: at, binary: false, cut: false, mime: null, abs }
}
