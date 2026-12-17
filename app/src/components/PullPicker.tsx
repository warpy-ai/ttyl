// The "+" menu's Pull request surface (#850): type an issue or pull request
// by number (`12`, `#12`, `owner/name#12` or a github.com link) and it opens
// in a tab of its own, in place of this one.

import { useEffect, useId, useRef, useState } from 'react'
import { parseRefInput } from '../lib/pulls.ts'
import { t } from '../lib/i18n/index.ts'

export function PullPicker({ repo, onOpen }: { repo: string | null; onOpen(repo: string, n: number): void }) {
  const id = useId()
  const [bad, setBad] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => input.current?.focus(), [])
  const submit = () => {
    const ref = parseRefInput(input.current?.value ?? '', repo)
    if (!ref) return setBad(true)
    onOpen(ref.repo, ref.n)
  }
  return (
    <div className="sub-body pr-pick">
      <label htmlFor={id}>{t('Issue or pull request')}</label>
      <input
        id={id}
        ref={input}
        placeholder={repo ? `#12, ${repo}#12` : 'owner/name#12'}
        onChange={() => setBad(false)}
        onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), submit())}
        spellCheck={false}
      />
      {bad && <div className="sub-error">{repo ? t('Type a number, owner/name#12 or a GitHub link.') : t('Type owner/name#12 or a GitHub link.')}</div>}
      <div className="pr-row">
        <button type="button" className="pr-btn" onClick={submit}>
          {t('Open it')}
        </button>
      </div>
    </div>
  )
}
