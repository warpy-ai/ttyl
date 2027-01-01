// The tabs every side panel can hold, a mate's or the Captain's: their names
// and marks (components/SidePanelShell.tsx draws them).

import { BookText, FileDiff, FolderOpen, Gamepad2, Globe, Info, Link2, Shapes, Smartphone, SquareTerminal, Users } from 'lucide-react'
import type { ReactNode } from 'react'
import { parseArtifactTab } from '../lib/artifacts.ts'
import { parseChangesTab } from '../lib/changes.ts'
import { CREW_TAB } from '../lib/crew.ts'
import { DETAILS_TAB } from '../lib/details.ts'
import { t } from '../lib/i18n/index.ts'
import { isIssue, parsePullTab } from '../lib/pulls.ts'
import { parseSurfaceTab, type SurfaceKind } from '../lib/surfaces.ts'
import type { ArtifactView } from '../lib/types.ts'
import { ArtifactGlyph } from './ArtifactTab.tsx'
import { JOURNAL_TAB } from './Journal.tsx'
import type { PanelTab } from './PanelStrip.tsx'
import { SIM_TAB } from './Simulator.tsx'
import type { PanelView } from './SidePanelShell.tsx'

/** Everything a mate has made, or a project's mates for the Captain. */
export const ARTIFACTS_TAB = 'artifacts'

/** A pull request's glyph: two branches joining. */
function PrGlyph({ size = 12 }: { size?: number }) {
  return (
    <svg className="pr-glyph" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path
        fill="currentColor"
        d="M1.5 3.25a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 1.5 3.25Zm5.677-.177L9.573.677A.25.25 0 0 1 10 .854V2.5h1A2.5 2.5 0 0 1 13.5 5v5.628a2.251 2.251 0 1 1-1.5 0V5a1 1 0 0 0-1-1h-1v1.646a.25.25 0 0 1-.427.177L7.177 3.427a.25.25 0 0 1 0-.354ZM3.75 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm8.25.75a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Z"
      />
    </svg>
  )
}

/** An issue's glyph: a dot in a ring. */
function IssueGlyph() {
  return (
    <svg className="pr-glyph" width="12" height="12" viewBox="0 0 16 16" aria-hidden>
      <path fill="currentColor" d="M8 9.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z" />
      <path fill="currentColor" d="M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Z" />
    </svg>
  )
}

/** A surface's name in the "+" menu and on its tab. */
export function surfaceName(k: SurfaceKind): string {
  return { browser: t('Browser'), terminal: t('Terminal'), files: t('Files'), studio: t('Studio'), diff: t('Diff'), pr: t('Issue or pull request'), linked: t('Linked items') }[k]
}

export function surfaceGlyph(k: SurfaceKind, size = 12): ReactNode {
  if (k === 'pr') return <PrGlyph size={size} />
  const Mark = { browser: Globe, terminal: SquareTerminal, files: FolderOpen, studio: Gamepad2, diff: FileDiff, linked: Link2 }[k]
  return <Mark size={size} aria-hidden />
}

/** The built-in tabs, by the letter that opens each. */
export const VIEW_KEYS = { [DETAILS_TAB]: 'I', [ARTIFACTS_TAB]: 'A', [CREW_TAB]: 'C', [JOURNAL_TAB]: 'J', [SIM_TAB]: 'M' } as const
type ViewId = keyof typeof VIEW_KEYS

const VIEWS = {
  [DETAILS_TAB]: { name: () => t('Details'), Mark: Info },
  [ARTIFACTS_TAB]: { name: () => t('Artifacts'), Mark: Shapes },
  [CREW_TAB]: { name: () => t('Crew'), Mark: Users },
  [JOURNAL_TAB]: { name: () => t('Journal'), Mark: BookText },
  [SIM_TAB]: { name: () => t('Simulator'), Mark: Smartphone },
}

/** Whether `id` is one of the built-in tabs. */
export const isPanelView = (id: string): boolean => id in VIEW_KEYS

export function panelView(id: ViewId, off?: string): PanelView {
  const { name, Mark } = VIEWS[id]
  return { id, name: name(), key: VIEW_KEYS[id], glyph: <Mark size={14} aria-hidden />, off }
}

/** The tab `id` if it is one every panel can hold, else null. */
export function commonTab(id: string, artifacts: Map<string, ArtifactView>, titles: Partial<Record<string, string>> = {}): PanelTab | null {
  if (id in VIEWS) {
    const { name, Mark } = VIEWS[id as ViewId]
    return { id, name: name(), label: name(), title: titles[id] ?? name(), glyph: <Mark size={12} aria-hidden />, count: id === ARTIFACTS_TAB ? artifacts.size : undefined }
  }
  const surf = parseSurfaceTab(id)
  if (surf) {
    const name = surfaceName(surf.kind)
    return { id, name: surf.n > 1 ? `${name} ${surf.n}` : name, title: name, glyph: surfaceGlyph(surf.kind) }
  }
  const art = parseArtifactTab(id)
  if (art) {
    const a = artifacts.get(art)
    return { id, name: a?.title ?? t('Artifact'), title: a?.title ?? t('Artifact'), label: t('Artifact {name}', { name: a?.title ?? '' }), glyph: <ArtifactGlyph kind={a?.kind ?? 'doc'} size={12} /> }
  }
  if (parseChangesTab(id)) return { id, name: t('Changes'), title: t('What this turn changed'), label: t('Changes'), glyph: <FileDiff size={12} aria-hidden /> }
  const pr = parsePullTab(id)
  if (pr) {
    const ref = `${pr.repo}#${pr.n}`
    return { id, name: `#${pr.n}`, title: ref, label: t('Pull request {ref}', { ref }), glyph: isIssue(ref) ? <IssueGlyph /> : <PrGlyph /> }
  }
  return null
}
