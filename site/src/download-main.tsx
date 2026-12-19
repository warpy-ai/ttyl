import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { DownloadApp } from './download/DownloadApp.tsx'
import './styles.css'
import { firstVisit } from './i18n.ts'
import { trackVisits } from './lib/analytics.ts'

firstVisit()
trackVisits()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <DownloadApp />
  </StrictMode>,
)
