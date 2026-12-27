// Settings → Workspaces → Sessions: what other agents ran in this project's
// folders, and bringing it in here (#1081). The scan is the same one the
// Mod+K sheet runs; this tab keeps the candidates this project's folders
// cover, plus the folders around them no project covers yet, and imports
// into this project rather than making a new one. Under the list, the
// sessions already imported, each saying whether a pickup could carry the
// agent's own conversation on (docs/SESSION-IMPORT.md).

import { useMemo } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { useBacklog } from '../lib/backlog.ts'
import { resumeBadge, shortPath, type ImportScope } from '../lib/import.ts'
import { ago } from '../lib/inbox.ts'
import { lastActive } from '../lib/project.ts'
import { agentView, useAgents } from '../lib/agents.ts'
import type { SessionView, WorkspaceView } from '../lib/types.ts'
import { AgentIcon } from '../components/AgentIcon.tsx'
import { Card } from '../components/SettingsKit.tsx'
import { ImportList } from './Import.tsx'
import { t, tn } from '../lib/i18n/index.ts'

/** Every folder the project works in: its directories and what its sources resolve to. */
export function scopeOf(w: WorkspaceView): ImportScope {
  const dirs = [...(w.dirs ?? [...(w.dir ? [w.dir] : []), ...w.repos]), ...(w.resolved ?? []).map((r) => r.path), ...(w.folders ?? [])]
  return { workspace: w.n, dirs: [...new Set(dirs.filter(Boolean))] }
}

export function WorkspaceSessions({ bridge, workspace }: { bridge: Bridge; workspace: WorkspaceView }) {
  const scope = useMemo(() => scopeOf(workspace), [workspace])
  return (
    <>
      <Card>
        <div className="set-ws-sessions">
          <p className="set-note">
            {t('ttyl looks through Claude Code, Codex, Cursor, Antigravity and the rest for sessions run in this project’s folders. Bringing them in reads their history only: the agents’ own files are never written or moved.')}
          </p>
          <ImportList bridge={bridge} scope={scope} />
        </div>
      </Card>
      <Card>
        <ImportedBacklog bridge={bridge} n={workspace.n} />
      </Card>
    </>
  )
}

/** The project's imported backlog sessions, newest first, with their resume outlook. */
function ImportedBacklog({ bridge, n }: { bridge: Bridge; n: number }) {
  useAgents()
  const backlog = useBacklog(bridge, n)
  const imported = backlog.filter((s) => s.imported).sort((a, b) => lastActive(b) - lastActive(a))
  const now = Date.now()
  return (
    <div className="set-ws-imported">
      <h3>{t('Already brought in')}</h3>
      {imported.length === 0 ? (
        <p className="set-note">{t('Nothing imported into this project yet.')}</p>
      ) : (
        <>
          <p className="set-note">{tn(imported.length, '{n} imported session waiting in the backlog.', '{n} imported sessions waiting in the backlog.')}</p>
          <ul className="set-ws-imported-rows">
            {imported.map((s) => (
              <ImportedRow key={s.id} s={s} now={now} />
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

function ImportedRow({ s, now }: { s: SessionView; now: number }) {
  const from = s.imported!
  const badge = resumeBadge(from)
  return (
    <li>
      <AgentIcon agent={from.agent} size={14} />
      <span className="tx">
        <b>{s.title}</b>
        <small className="dim">
          <span className="mono">{shortPath(from.folder)}</span>
          {' · '}
          {agentView(from.agent)?.label ?? from.agent}
          {' · '}
          {ago(lastActive(s), now)}
        </small>
      </span>
      {badge && <span className={`resume ${badge.native ? 'native' : 'history'}`}>{badge.label}</span>}
    </li>
  )
}
