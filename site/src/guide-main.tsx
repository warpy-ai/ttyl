import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { GuideShell } from './guide/shell.tsx'
import { PAGES } from './guide/pages.tsx'
import './styles.css'

// Each guide page's HTML names its page on the root element.
const root = document.getElementById('root')!
const page = PAGES.find((p) => p.slug === root.dataset.page) ?? PAGES[0]!

createRoot(root).render(
  <StrictMode>
    <GuideShell page={page} pages={PAGES} />
  </StrictMode>,
)
