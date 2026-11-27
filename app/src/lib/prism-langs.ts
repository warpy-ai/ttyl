// Grammars prism-react-renderer leaves out but pull requests and mates use
// all the time: shell, diffs, TOML, Dockerfiles and the rest. Prism's
// components register themselves on a global `Prism`, so this points that at
// prism-react-renderer's copy and loads them in dependency order. It loads
// with the code block, the first time a reply has code.

import { Prism } from 'prism-react-renderer'

const g = globalThis as unknown as { Prism?: typeof Prism }
g.Prism = Prism

// Each `await` keeps the order: a grammar can extend one loaded before it.
export const ready: Promise<void> = (async () => {
  await import('prismjs/components/prism-bash.js')
  await import('prismjs/components/prism-diff.js')
  await import('prismjs/components/prism-toml.js')
  await import('prismjs/components/prism-ini.js')
  await import('prismjs/components/prism-docker.js')
  await import('prismjs/components/prism-makefile.js')
  await import('prismjs/components/prism-ruby.js')
  await import('prismjs/components/prism-java.js')
  await import('prismjs/components/prism-csharp.js')
  await import('prismjs/components/prism-markup-templating.js')
  await import('prismjs/components/prism-php.js')
  await import('prismjs/components/prism-scss.js')
  await import('prismjs/components/prism-lua.js')
  await import('prismjs/components/prism-powershell.js')
  await import('prismjs/components/prism-hcl.js')
  await import('prismjs/components/prism-nginx.js')
  await import('prismjs/components/prism-elixir.js')
  await import('prismjs/components/prism-zig.js')
  await import('prismjs/components/prism-protobuf.js')
  await import('prismjs/components/prism-dart.js')
  await import('prismjs/components/prism-scala.js')
  await import('prismjs/components/prism-http.js')
  await import('prismjs/components/prism-properties.js')
  await import('prismjs/components/prism-git.js')
  await import('prismjs/components/prism-csv.js')
})()
