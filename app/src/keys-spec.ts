// `bun run keys:spec`: writes docs/SPEC.md's shortcut table from lib/keys.ts.
import { withSpecTable } from './lib/keys.ts'

const spec = new URL('../../docs/SPEC.md', import.meta.url)
const before = await Bun.file(spec).text()
const after = withSpecTable(before)
await Bun.write(spec, after)
console.log(after === before ? 'docs/SPEC.md: the shortcut table is current' : 'docs/SPEC.md: wrote the shortcut table')
