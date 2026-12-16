// Writes the two files ttyld's in-process Claude engine (crates/ttyld/src/direct.rs,
// issue #827) embeds, so it serves the same tools and gives Claude the same
// instructions as the worker: the tool list as MCP describes it, and the rules text.
// Run `bun scripts/gen-direct-assets.ts` after changing src/tools.ts.
import { writeFileSync } from 'node:fs'
import { TOOLS, INSTRUCTIONS } from '../src/tools.ts'

const out = new URL('../../crates/ttyld/src/direct/', import.meta.url)
writeFileSync(new URL('tools.json', out), JSON.stringify(TOOLS, null, 1) + '\n')
writeFileSync(new URL('instructions.txt', out), INSTRUCTIONS + '\n')
console.log(`${TOOLS.length} tools`)
