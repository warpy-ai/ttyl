// A workspace's coding team, in its settings: pm, eng and review working in
// the workspace's repositories, what each role still needs, the pm's
// weekday triage, and the team's recent runs (docs/SPEC.md, "Coding team").

import { useEffect, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { appName } from '../lib/integrations.ts'
import { phaseText, runChain, runTitle } from '../lib/team.ts'
import type { FactoryView, RoutineView, RunView } from '../lib/types.ts'
import { IntegrationsList } from './Integrations.tsx'
import { TeamActivity } from '../components/TeamActivity.tsx'
import { t, tx } from '../lib/i18n/index.ts'

const err = (e: unknown) => String((e as Error).message ?? e)

const NAMES: Record<string, string> = { linear: 'Linear', github: 'GitHub', jira: 'Jira', gitlab: 'GitLab', clickup: 'ClickUp' }

/** How a run goes, step by step, so the section explains itself. */
const FLOW: { who: string; what: string }[] = [
  { who: t('You'), what: t('Give pm an issue or an idea') },
  { who: 'pm', what: t('Writes a short spec and hands it to eng') },
  { who: 'eng', what: t('Builds it in its own worktree and opens a PR') },
  { who: 'review', what: t('Checks the PR and asks you to merge') },
]

const base = (p: string) => p.split('/').filter(Boolean).pop() ?? p

/**
 * The Team section of workspace `workspace`. `saved` is false until the
 * workspace exists; `hasRepo` says whether its saved settings give the team
 * a repository (or a folder that is a git checkout) to work in.
 */
export function WorkspaceTeam({ bridge, workspace, saved, hasRepo }: { bridge: Bridge; workspace: number; saved: boolean; hasRepo: boolean }) {
  const [team, setTeam] = useState<FactoryView | null>(null)
  const [routine, setRoutine] = useState<RoutineView | null>(null)
  const [runs, setRuns] = useState<RunView[]>([])
  const [connect, setConnect] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [confirmOff, setConfirmOff] = useState(false)
  // Bumped on each reload, so the activity graph refreshes with the runs.
  const [version, setVersion] = useState(0)

  const reload = async () => {
    try {
      const t = await bridge.api<FactoryView>('GET', `/v1/workspaces/${workspace}/team`)
      setTeam(t)
      if (!t.on) return
      const [rs, routines] = await Promise.all([
        bridge.api<RunView[]>('GET', `/v1/runs?limit=5&team=true&workspace=${workspace}`),
        bridge.api<RoutineView[]>('GET', '/v1/routines'),
      ])
      setRuns(rs)
      setVersion((v) => v + 1)
      setRoutine(routines.find((r) => r.id === t.routine_id) ?? null)
    } catch (e) {
      setError(err(e))
    }
  }
  useEffect(() => {
    setTeam(null)
    setRuns([])
    setRoutine(null)
    setConnect(null)
    setError(null)
    setConfirmOff(false)
    void reload()
    return bridge.onEvent((ev) => {
      if (ev.type === 'integration' || ev.type === 'mate' || ev.type === 'mate_closed') void reload()
      if (ev.type === 'handoff' || ev.type === 'merge') void reload()
      if (ev.type === 'workspace' && ev.workspace.n === workspace) void reload()
    })
  }, [bridge, workspace])

  const setup = async () => {
    if (busy) return
    setBusy(t('Setting up…'))
    setError(null)
    try {
      setTeam(await bridge.api<FactoryView>('POST', `/v1/workspaces/${workspace}/team`))
      void reload()
    } catch (e) {
      setError(err(e))
    } finally {
      setBusy(null)
    }
  }

  const pickIssues = async (issues: string) => {
    setError(null)
    try {
      setTeam(await bridge.api<FactoryView>('PATCH', `/v1/workspaces/${workspace}/team`, { issues }))
      void reload()
    } catch (e) {
      setError(err(e))
    }
  }

  const turnOff = async () => {
    if (!confirmOff) return setConfirmOff(true)
    setConfirmOff(false)
    setBusy(t('Removing…'))
    setError(null)
    try {
      setTeam(await bridge.api<FactoryView>('DELETE', `/v1/workspaces/${workspace}/team`))
      setRuns([])
      setRoutine(null)
    } catch (e) {
      setError(err(e))
    } finally {
      setBusy(null)
    }
  }

  if (!team) {
    // Loading, or ttyld couldn't say: show why rather than nothing.
    if (!error) return null
    return (
      <div className="field team">
        <span>{t('Coding team')}</span>
        <div className="manage-error">{t("Couldn't load this workspace's coding team: {error}", { error })}</div>
      </div>
    )
  }
  const tracker = team.issue_sources.find((x) => x.id === team.issues)?.name ?? team.issues
  const ready = team.on && team.roles.every((r) => r.installed && r.missing.length === 0)
  return (
    <div className="field team">
      <span>{t('Coding team')}</span>
      <div className="team-body">
        <p className="dim intro">
          {team.repos.length > 1
            ? t("Three mates that ship code in this workspace's repositories. You hand pm the work; the only step that needs you again is the merge.")
            : t("Three mates that ship code in this workspace's repository. You hand pm the work; the only step that needs you again is the merge.")}
        </p>
        <ol className="team-flow" aria-label={t('How a run goes')}>
          {FLOW.map((s, i) => (
            <li key={s.who}>
              <span className="n">{i + 1}</span>
              <b className={i === 0 ? '' : 'mono'}>{s.who}</b>
              <span className="dim">{s.what}</span>
            </li>
          ))}
        </ol>

        {saved && (
          <label className="team-issues">
            <span className="dim">{t('Issues from')}</span>
            <select value={team.issues} onChange={(e) => void pickIssues(e.target.value)} aria-label={t('Where pm takes issues from')}>
              {team.issue_sources.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
            <small className="dim">{t('pm reads, comments on and moves issues there.')}</small>
          </label>
        )}

        {!team.on ? (
          <div className="team-setup-foot">
            <small className="dim">
              {!saved
                ? t('Create the workspace first.')
                : hasRepo
                  ? team.repos.length
                    ? t('pm, eng and review start here and work in {repos}.', { repos: team.repos.map(base).join(', ') })
                    : t("pm, eng and review start here and work in this workspace's folder.")
                  : t('Add a git repository above and save first: the team works in it.')}
            </small>
            <button type="button" className="btn primary" disabled={!!busy || !saved || !hasRepo} onClick={() => void setup()}>
              {busy ?? t('Set up a team here')}
            </button>
          </div>
        ) : (
          <>
            <div className="team-repo">
              <span className="dim">{t('Working on')}</span>{' '}
              <span className="mono" title={team.repos.join('\n')}>
                {team.repos.length ? team.repos.map(base).join(', ') : '—'}
              </span>
              <button type="button" className="link" disabled={!!busy} onClick={() => void turnOff()} onBlur={() => setConfirmOff(false)}>
                {confirmOff ? t('Remove the team? Its mates stay open') : t('remove team')}
              </button>
            </div>
            <ul className="profiles roles">
              {team.roles.map((r) => (
                <li key={r.role} className={connect === r.role ? 'expanded' : ''}>
                  <div className="role-row">
                    <div className="main">
                      <div className="line1">
                        <span className="who mono">{r.role}</span>
                        {r.mate && <span className="chip">{t('open')}</span>}
                      </div>
                      <div className="dim role-blurb">{r.blurb}</div>
                    </div>
                    <div className="row-actions">
                      {!r.installed ? (
                        <span className="pill warn">{t('not installed')}</span>
                      ) : r.missing.length === 0 ? (
                        <span className="pill ok">{t('ready')}</span>
                      ) : (
                        <button type="button" className="btn" onClick={() => setConnect(connect === r.role ? null : r.role)}>
                          {t('Connect {apps}', { apps: r.missing.map((m) => NAMES[m] ?? appName(m)).join(t(' and ')) })}
                        </button>
                      )}
                    </div>
                  </div>
                  {connect === r.role && (
                    <div className="role-connect">
                      <IntegrationsList bridge={bridge} profile={r.role} />
                    </div>
                  )}
                </li>
              ))}
            </ul>
            <small className="dim">{t("Sign-ins belong to the pm, eng and review profiles, so every workspace's team shares them.")}</small>

            {routine && (
              <div className="team-routine">
                <div style={{ flex: 1 }}>
                  <div>{t('Weekday triage at 9:00')}</div>
                  <div className="dim" style={{ fontSize: 12 }}>
                    {t("This workspace's pm picks the top unstarted {tracker} issue assigned to you and starts a run.", { tracker })}
                  </div>
                </div>
                <label className="switch" title={routine.enabled ? t('Pause') : t('Turn on')}>
                  <input
                    type="checkbox"
                    checked={routine.enabled}
                    aria-label={t('Weekday triage')}
                    onChange={async (e) => {
                      try {
                        setRoutine(await bridge.api<RoutineView>('PATCH', `/v1/routines/${routine.id}`, { enabled: e.target.checked }))
                      } catch (x) {
                        setError(err(x))
                      }
                    }}
                  />
                  <span />
                </label>
              </div>
            )}

            {runs.length > 0 ? (
              <>
                <div className="team-heading dim">{t('Activity')}</div>
                <TeamActivity bridge={bridge} version={version} workspace={workspace} />
                <div className="team-heading dim">{t('Recent runs')}</div>
                <ul className="team-runs">
                  {runs.map((r) => (
                    <li key={r.id}>
                      <span className="title">{runTitle(r)}</span>
                      <span className="dim">
                        <span className="mono chain">{runChain(r)}</span> · {phaseText(r)}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <div className="team-start">
                <b>{ready ? t('Ready for a first run.') : t('Almost ready.')}</b>{' '}
                <span className="dim">
                  {(() => {
                    const like = {
                      a: <span className="mono">@pm take LIN-42</span>,
                      b: <span className="mono">@pm add a CSV export to reports</span>,
                    }
                    return ready
                      ? tx('Message pm with an issue or an idea, like {a} or {b}. Runs show up here.', like)
                      : tx('Connect what each mate needs above, then message pm, like {a} or {b}. Runs show up here.', like)
                  })()}
                </span>
              </div>
            )}
          </>
        )}
        {error && <div className="manage-error">{error}</div>}
      </div>
    </div>
  )
}
