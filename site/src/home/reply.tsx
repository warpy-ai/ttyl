// The hero's streaming reply (docs/designs/tabs.html, Reply.tsx's timings):
// words develop out of a blur in the mate's tint, a caret leads them, and the
// reply starts over after a pause. The words are spans in one block of HTML,
// and the timer only toggles their classes, so React never re-renders them.

import { useEffect, useLayoutEffect, useMemo, useRef, type CSSProperties } from 'react'
import { t } from '@/i18n.ts'
import { REDUCED } from './look.ts'

/** Wraps each word of `html` in `<span class="w" data-i>`; `n` is how many. */
function splitWords(html: string) {
  const root = document.createElement('div')
  root.innerHTML = html
  let n = 0
  const walk = (el: Node) =>
    [...el.childNodes].forEach((c) => {
      if (c.nodeType !== Node.TEXT_NODE) return walk(c)
      const f = document.createDocumentFragment()
      for (const w of (c.textContent ?? '').split(/(\s+)/)) {
        if (!w) continue
        if (/^\s+$/.test(w)) {
          f.append(w)
          continue
        }
        const span = document.createElement('span')
        span.className = 'w'
        span.dataset.i = String(n++)
        span.textContent = w
        f.append(span)
      }
      c.replaceWith(f)
    })
  walk(root)
  return { html: root.innerHTML + '<span class="rcaret"></span>', n }
}

/** Shows the first `shown` of `n` words; `fresh` ones develop in. */
function paint(el: HTMLElement, shown: number, n: number, fresh: boolean) {
  let k = 0
  for (const w of el.querySelectorAll<HTMLElement>('.w')) {
    const i = Number(w.dataset.i)
    if (i < shown && !w.classList.contains('on')) {
      w.classList.add('on')
      if (fresh) {
        w.classList.add('dev')
        w.style.setProperty('--d', `${Math.min(k++ * 16, 60)}ms`)
      }
    }
    if (i >= shown) w.classList.remove('on', 'dev')
  }
  for (const b of el.querySelectorAll('h3,p,ul,li,table,tr')) b.classList.toggle('pend', !b.querySelector('.w.on'))
  const caret = el.querySelector<HTMLElement>('.rcaret')!
  caret.style.display = shown >= n ? 'none' : ''
  const on = el.querySelectorAll('.w.on')
  on[on.length - 1]?.after(caret)
  const body = el.closest('.body')
  if (body) body.scrollTop = body.scrollHeight
}

export function Reply({ active, ink }: { active: boolean; ink: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const words = useMemo(
    () =>
      splitWords(
        t(
          '<h3>Receipts are ready to push</h3><p>I rebased <code>feat/receipts</code> on main and ran the whole suite. Nothing else changed on the branch.</p><ul><li><b>412</b> tests passed, none skipped</li><li>The PDF renderer moved into <code>lib/receipts.ts</code></li><li>Closes <a>#118</a> and the follow-up in <a>#121</a></li></ul><table><tr><th>File</th><th>Added</th><th>Removed</th></tr><tr><td>lib/receipts.ts</td><td class="n">+184</td><td class="n m">−12</td></tr><tr><td>views/Billing.tsx</td><td class="n">+23</td><td class="n m">−41</td></tr></table><p>Want me to open the pull request now?</p>',
        ),
      ),
    [],
  )
  const shown = useRef(REDUCED ? words.n : 0)
  useLayoutEffect(() => paint(ref.current!, shown.current, words.n, false), [words.n])
  useEffect(() => {
    if (!active || REDUCED) return
    let hold = 0
    const id = setInterval(() => {
      const el = ref.current!
      if (shown.current >= words.n) {
        hold ||= performance.now() + 2800
        if (performance.now() < hold) return
        hold = 0
        shown.current = 0
        paint(el, 0, words.n, false)
        return
      }
      shown.current = Math.min(words.n, shown.current + 2 + Math.floor(Math.random() * 3))
      paint(el, shown.current, words.n, true)
    }, 90)
    return () => clearInterval(id)
  }, [active, words.n])
  return <div ref={ref} className="md live" style={{ '--ink': ink } as CSSProperties} dangerouslySetInnerHTML={{ __html: words.html }} />
}
