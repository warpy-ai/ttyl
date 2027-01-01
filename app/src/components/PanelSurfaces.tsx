// What backs the side panel's surfaces, a mate's or the Captain's: the same
// browser, shells and file tree, pointed at a mate's folders or at the
// project's (lib/scope.ts).

import { useEffect, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { t } from '../lib/i18n/index.ts'
import { renameTab } from '../lib/panel.ts'
import { studioStore } from '../lib/studio.ts'
import type { PanelControl, PanelTerms } from '../lib/panelHooks.ts'
import { pullTabId } from '../lib/pulls.ts'
import type { SurfaceBackends } from '../lib/surfaces.ts'
import type { MateView } from '../lib/types.ts'
import { BrowserSurface } from '../views/BrowserSurface.tsx'
import { FilesSurface } from '../views/FilesSurface.tsx'
import { StudioSurface } from '../views/StudioSurface.tsx'
import { TerminalSurface } from '../views/TerminalSurface.tsx'
import { PullPicker } from './PullPicker.tsx'
import type { Recipient } from './PullTab.tsx'

interface Options {
  bridge: Bridge
  panel: PanelControl
  terms: PanelTerms
  workspace: number
  mates: MateView[]
  /** The repository a bare number means. */
  repo: string | null
  /** Which file trees show hidden files (`useHiddenFiles`). */
  files: HiddenFiles
  /** Who the panel belongs to, for what Studio asks of it. */
  to: Recipient
  /** Shows the links the conversation made. */
  onLinked(): void
}

interface HiddenFiles {
  /** Changes when the folders do: another session or project starts the tree over. */
  scope: string
  on(tab: string): boolean
  toggle(tab: string): void
}

/** "Show hidden files", per Files tab, until the folders change. */
export function useHiddenFiles(scope: string): HiddenFiles {
  const [at, setAt] = useState<Record<string, string>>({})
  useEffect(() => setAt({}), [scope])
  return {
    scope,
    on: (tab) => at[tab] === scope,
    toggle: (tab) => setAt(({ [tab]: old, ...rest }) => (old === scope ? rest : { ...rest, [tab]: scope })),
  }
}

export function panelSurfaces({ bridge, panel, terms, workspace, mates, repo, files, to, onLinked }: Options): SurfaceBackends {
  const { scope, store } = panel
  return {
    pr: {
      // The tab becomes the pull request it was asked for.
      render: (tabId) => <PullPicker key={tabId} repo={repo} onOpen={(r, n) => store.act((s) => renameTab(s, tabId, pullTabId(r, n)))} />,
    },
    linked: { open: onLinked },
    browser: { render: (tabId, visible) => <BrowserSurface key={tabId} bridge={bridge} mate={scope} tab={tabId} n={workspace} mates={mates} visible={visible} /> },
    terminal: {
      // A program goes by its title; a shell is just Terminal.
      name: (tabId) => {
        const term = terms.termOf(tabId)
        return term && term.kind !== 'shell' ? term.title : undefined
      },
      render: (tabId, visible) => <TerminalSurface key={tabId} bridge={bridge} term={terms.termOf(tabId)} visible={visible} focus={terms.takesKeys} />,
      // A tab of its own each time, with a shell of its own.
      open: terms.openTerm,
    },
    studio: {
      render: (tabId, visible) => <StudioSurface key={`${tabId}:${files.scope}`} bridge={bridge} scope={scope} visible={visible} to={to} onRun={terms.runTerm} />,
      menu: (_tabId, close) => (
        <button role="menuitem" onClick={() => (close(), studioStore(bridge, scope).reload())}>
          {t('Read the game’s files again')}
        </button>
      ),
    },
    files: {
      render: (tabId) => <FilesSurface key={tabId} bridge={bridge} mate={scope} scope={files.scope} hidden={files.on(tabId)} />,
      menu: (tabId, close) => (
        <button
          role="menuitemcheckbox"
          aria-checked={files.on(tabId)}
          onClick={() => {
            close()
            files.toggle(tabId)
          }}
        >
          {t('Show hidden files')}
        </button>
      ),
    },
  }
}
