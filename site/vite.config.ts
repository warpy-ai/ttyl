import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  build: {
    outDir: 'dist',
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        guide: fileURLToPath(new URL('./guide/index.html', import.meta.url)),
        'guide-layout': fileURLToPath(new URL('./guide/layout/index.html', import.meta.url)),
        'guide-workspaces': fileURLToPath(new URL('./guide/workspaces/index.html', import.meta.url)),
        'guide-focus': fileURLToPath(new URL('./guide/focus/index.html', import.meta.url)),
      },
    },
  },
})
