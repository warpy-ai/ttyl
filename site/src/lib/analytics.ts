// Vercel Web Analytics, loaded without a package: the same queue stub and
// script tag `@vercel/analytics` injects. Visits show in Vercel once the
// owner turns Web Analytics on for the project; until then the script 404s
// harmlessly. Production builds only, so `vite dev` never sends a visit.

declare global {
  interface Window {
    va?: (...args: unknown[]) => void
    vaq?: unknown[][]
  }
}

export function trackVisits(): void {
  if (!import.meta.env.PROD || typeof document === 'undefined') return
  window.va ??= (...args) => {
    ;(window.vaq ??= []).push(args)
  }
  if (document.querySelector('script[data-ttyl-analytics]')) return
  const s = document.createElement('script')
  s.src = '/_vercel/insights/script.js'
  s.defer = true
  s.dataset.ttylAnalytics = ''
  document.head.appendChild(s)
}
