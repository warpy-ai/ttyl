import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  // scripts/sandbox-app.sh moves the dev server off 1420, so it runs beside
  // your own `bun tauri dev`.
  server: { port: Number(process.env.TTYL_VITE_PORT ?? 1420), strictPort: true },
  envPrefix: ['VITE_', 'TAURI_'],
  build: { target: 'safari16', outDir: 'dist' },
})
