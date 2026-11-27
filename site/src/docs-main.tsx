import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { DocsApp } from './docs/DocsApp.tsx'
import './styles.css'
import { firstVisit } from './i18n.ts'

firstVisit()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <DocsApp />
  </StrictMode>,
)
