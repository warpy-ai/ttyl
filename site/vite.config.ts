import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Connect, type Plugin } from 'vite'
import { frontMatter } from './src/blog/front-matter.ts'
import { THEMES, tokens, type Theme } from './src/lib/app-theme/theme.ts'

// /docs/<page>/ (and /pt-BR/docs/<page>/) is one app (docs/index.html) that routes in the browser.
// vercel.json rewrites the same paths in production.
function docsRoutes(): Plugin {
  const rewrite: Connect.NextHandleFunction = (req, _res, next) => {
    const url = req.url ?? ''
    if (/^(\/pt-BR)?\/docs(\/[^.]*)?(\?.*)?$/.test(url) && !url.startsWith('/docs/index.html')) req.url = '/docs/index.html'
    else if (/^(\/pt-BR)?\/blog(\/[^.]*)?(\?.*)?$/.test(url) && !url.startsWith('/blog/index.html')) req.url = '/blog/index.html'
    else if (/^(\/pt-BR)?\/download(\/[^.]*)?(\?.*)?$/.test(url) && !url.startsWith('/download/index.html')) req.url = '/download/index.html'
    // The home page in Portuguese is the same page; it reads the path.
    else if (/^\/pt-BR\/?(\?.*)?$/.test(url)) req.url = '/index.html'
    next()
  }
  return {
    name: 'docs-routes',
    configureServer: (server) => void server.middlewares.use(rewrite),
    configurePreviewServer: (server) => void server.middlewares.use(rewrite),
  }
}

/**
 * Every page paints in the app's Default theme (Warm ink) before any script
 * runs: its tokens for both schemes, mixed by the app's own theme engine, and
 * the browser's bar in the same background.
 */
function themeTokens(): Plugin {
  const { light, dark } = THEMES[0]! as Required<Theme>
  const decl = (o: Record<string, string>) => Object.entries(o).map(([k, v]) => `${k}: ${v};`).join(' ')
  const css = `:root { ${decl(tokens(light, 'light'))} }\n@media (prefers-color-scheme: dark) { :root { ${decl(tokens(dark, 'dark'))} } }`
  return {
    name: 'theme-tokens',
    transformIndexHtml: () => [
      { tag: 'style', children: css, injectTo: 'head-prepend' },
      { tag: 'meta', attrs: { name: 'theme-color', media: '(prefers-color-scheme: light)', content: light.bg }, injectTo: 'head' },
      { tag: 'meta', attrs: { name: 'theme-color', media: '(prefers-color-scheme: dark)', content: dark.bg }, injectTo: 'head' },
    ],
  }
}

const SITE = 'https://www.ttyl.sh'
const POSTS_DIR = fileURLToPath(new URL('./src/blog/posts', import.meta.url))

type PostMeta = { slug: string; title: string; description: string; date: string; author: string }

function readPosts(locale?: string): PostMeta[] {
  return readdirSync(POSTS_DIR)
    .filter((f) => f.endsWith('.md'))
    .map((f) => {
      const slug = f.slice(0, -3)
      let src = readFileSync(`${POSTS_DIR}/${f}`, 'utf8')
      if (locale) {
        try {
          src = readFileSync(`${POSTS_DIR}/${locale}/${f}`, 'utf8')
        } catch {
          /* no translation: the English post */
        }
      }
      const { meta } = frontMatter(src)
      return { slug, title: meta.title ?? slug, description: meta.description ?? '', date: meta.date ?? '', author: meta.author ?? '' }
    })
    .sort((a, b) => b.date.localeCompare(a.date))
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/**
 * The blog is one app (blog/index.html), but a shared link should preview the
 * post, not the blog. So the build writes a copy of the page per post with the
 * post's title, description and canonical URL, plus /blog/rss.xml. Vercel
 * serves those files before its /blog rewrite.
 */
function blogPages(): Plugin {
  return {
    name: 'blog-pages',
    apply: 'build',
    // After Vite has written the HTML, so the blog page has its hashed asset URLs.
    writeBundle(opts) {
      const dir = opts.dir ?? 'dist'
      const emit = (fileName: string, source: string) => {
        const path = join(dir, fileName)
        mkdirSync(dirname(path), { recursive: true })
        writeFileSync(path, source)
      }
      const html = readFileSync(join(dir, 'blog/index.html'), 'utf8')
      for (const [prefix, locale, suffix] of [['', undefined, 'ttyl blog'], ['pt-BR/', 'pt-BR', 'blog do ttyl']] as const) {
        for (const p of readPosts(locale)) {
          const url = `${SITE}/${prefix}blog/${p.slug}/`
          const title = `${p.title} · ${suffix}`
          const out = html
            .replace(/<html lang="[^"]*">/, `<html lang="${locale ?? 'en'}">`)
            .replace(/<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`)
            .replace(/(<meta name="description" content=")[^"]*"/, `$1${esc(p.description)}"`)
            .replace(/(<meta property="og:title" content=")[^"]*"/, `$1${esc(p.title)}"`)
            .replace(/(<meta property="og:description" content=")[^"]*"/, `$1${esc(p.description)}"`)
            .replace(/(<meta property="og:url" content=")[^"]*"/, `$1${url}"`)
            .replace(/(<link rel="canonical" href=")[^"]*"/, `$1${url}"`)
            .replace('<meta name="twitter:card"', `<meta property="og:type" content="article" />\n    <meta property="article:published_time" content="${p.date}" />\n    <meta name="twitter:card"`)
          emit(`${prefix}blog/${p.slug}/index.html`, out)
        }
      }
      const items = readPosts()
        .map(
          (p) => `    <item>
      <title>${esc(p.title)}</title>
      <link>${SITE}/blog/${p.slug}/</link>
      <guid>${SITE}/blog/${p.slug}/</guid>
      <pubDate>${new Date(`${p.date}T12:00:00Z`).toUTCString()}</pubDate>
      <description>${esc(p.description)}</description>${p.author ? `\n      <dc:creator>${esc(p.author)}</dc:creator>` : ''}
    </item>`,
        )
        .join('\n')
      emit(
        'blog/rss.xml',
        `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>ttyl blog</title>
    <link>${SITE}/blog/</link>
    <atom:link href="${SITE}/blog/rss.xml" rel="self" type="application/rss+xml" />
    <description>Notes from the people building ttyl: why it exists, how it works and what ships next.</description>
    <language>en</language>
${items}
  </channel>
</rss>
`,
      )
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), themeTokens(), docsRoutes(), blogPages()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  build: {
    outDir: 'dist',
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        docs: fileURLToPath(new URL('./docs/index.html', import.meta.url)),
        blog: fileURLToPath(new URL('./blog/index.html', import.meta.url)),
        download: fileURLToPath(new URL('./download/index.html', import.meta.url)),
      },
    },
  },
})
