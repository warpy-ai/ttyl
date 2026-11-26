import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { DocsApp } from './docs/DocsApp.tsx'
import './styles.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <DocsApp />
  </StrictMode>,
)
