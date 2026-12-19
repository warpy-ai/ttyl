import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BlogApp } from './blog/BlogApp.tsx'
import './styles.css'
import { firstVisit } from './i18n.ts'
import { trackVisits } from './lib/analytics.ts'

firstVisit()
trackVisits()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BlogApp />
  </StrictMode>,
)
