import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Connect, type Plugin } from 'vite'

// /docs/<page>/ (and /pt-BR/docs/<page>/) is one app (docs/index.html) that routes in the browser.
// vercel.json rewrites the same paths in production.
function docsRoutes(): Plugin {
  const rewrite: Connect.NextHandleFunction = (req, _res, next) => {
    const url = req.url ?? ''
    if (/^(\/pt-BR)?\/docs(\/[^.]*)?(\?.*)?$/.test(url) && !url.startsWith('/docs/index.html')) req.url = '/docs/index.html'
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

export default defineConfig({
  plugins: [react(), tailwindcss(), docsRoutes()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  build: {
    outDir: 'dist',
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        docs: fileURLToPath(new URL('./docs/index.html', import.meta.url)),
      },
    },
  },
})
