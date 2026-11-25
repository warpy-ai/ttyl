// The Team tab: the coding team (pm, eng, review) pointed at one repository,
// what each role still needs, the pm's triage routine, and recent runs
// (docs/SPEC.md, "Coding team").

import { useEffect, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { appName } from '../lib/integrations.ts'
import { phaseText, runTitle } from '../lib/team.ts'
import type { FactoryView, RoutineView, RunView } from '../lib/types.ts'
import { IntegrationsList } from './Integrations.tsx'
import { TeamActivity } from '../components/TeamActivity.tsx'

const err = (e: unknown) => String((e as Error).message ?? e)

const NAMES: Record<string, string> = { linear: 'Linear', github: 'GitHub' }

export function TeamTab({ bridge }: { bridge: Bridge }) {
  const [team, setTeam] = useState<FactoryView | null>(null)
  const [routine, setRoutine] = useState<RoutineView | null>(null)
  const [runs, setRuns] = useState<RunView[]>([])
  const [repo, setRepo] = useState('')
  const [editing, setEditing] = useState(false)
  const [connect, setConnect] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Bumped on each reload, so the activity graph refreshes with the runs.
  const [version, setVersion] = useState(0)

  const reload = async () => {
    try {
      const t = await bridge.api<FactoryView>('GET', '/v1/factory')
      setTeam(t)
      const [rs, routines] = await Promise.all([
        bridge.api<RunView[]>('GET', '/v1/runs?limit=5'),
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
    void reload()
    return bridge.onEvent((ev) => {
      if (ev.type === 'integration' || ev.type === 'mate' || ev.type === 'mate_closed') void reload()
      if (ev.type === 'handoff' || ev.type === 'merge') void reload()
    })
  }, [bridge])

  const setup = async () => {
    setBusy(true)
    setError(null)
    try {
      setTeam(await bridge.api<FactoryView>('POST', '/v1/factory', { repo: repo.trim() }))
      setEditing(false)
      void reload()
    } catch (e) {
      setError(err(e))
    } finally {
      setBusy(false)
    }
  }

  if (!team) return <div className="manage-body">{error && <div className="manage-error">{error}</div>}</div>

  const ready = team.repo && team.roles.every((r) => r.installed && r.missing.length === 0)
  return (
    <div className="manage-body team">
      <p className="dim intro">
        Three mates that ship code. <b>pm</b> turns an issue into a spec, <b>eng</b> builds it in its own worktree and
        opens the pull request, <b>review</b> checks it and asks you to merge. You only say yes to the merge.
      </p>

      {!team.repo || editing ? (
        <form
          className="new-profile"
          onSubmit={(e) => {
            e.preventDefault()
            void setup()
          }}
        >
          <input
            className="mono"
            value={repo}
            onChange={(e) => setRepo(e.target.value)}
            placeholder="~/code/your-repo"
            aria-label="Repository folder"
            required
          />
          <button className="btn primary" type="submit" disabled={busy}>
            {team.repo ? 'Switch' : 'Set up the team'}
          </button>
        </form>
      ) : (
        <div className="team-repo">
          <span className="dim">Working on</span> <span className="mono">{team.repo}</span>
          <button
            className="link"
            onClick={() => {
              setRepo(team.repo ?? '')
              setEditing(true)
            }}
          >
            change
          </button>
        </div>
      )}
      {error && <div className="manage-error">{error}</div>}

      {team.repo && (
        <ul className="profiles roles">
          {team.roles.map((r) => (
            <li key={r.role} className={connect === r.role ? 'expanded' : ''}>
              <div className="role-row">
                <div className="main">
                  <div className="line1">
                    <span className="who mono">{r.role}</span>
                    {r.mate && <span className="chip">open</span>}
                  </div>
                  <div className="dim role-blurb">{r.blurb}</div>
                </div>
                <div className="row-actions">
                  {!r.installed ? (
                    <span className="pill warn">not installed</span>
                  ) : r.missing.length === 0 ? (
                    <span className="pill ok">ready</span>
                  ) : (
                    <button className="btn" onClick={() => setConnect(connect === r.role ? null : r.role)}>
                      Connect {r.missing.map((m) => NAMES[m] ?? appName(m)).join(' and ')}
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
      )}

      {routine && (
        <div className="team-routine">
          <div style={{ flex: 1 }}>
            <div>Weekday triage at 9:00</div>
            <div className="dim" style={{ fontSize: 12 }}>
              pm picks the top unstarted Linear issue assigned to you and starts a run.
            </div>
          </div>
          <label className="switch" title={routine.enabled ? 'Pause' : 'Turn on'}>
            <input
              type="checkbox"
              checked={routine.enabled}
              aria-label="Weekday triage"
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
          <div className="team-heading dim">Activity</div>
          <TeamActivity bridge={bridge} version={version} />
          <div className="team-heading dim">Recent runs</div>
          <ul className="team-runs">
            {runs.map((r) => (
              <li key={r.id}>
                <span className="title">{runTitle(r)}</span>
                <span className="dim">{phaseText(r)}</span>
              </li>
            ))}
          </ul>
        </>
      ) : (
        team.repo && (
          <small className="dim">
            {ready ? 'Ready. ' : ''}Start a run by giving pm an issue: <span className="mono">@pm take LIN-42</span>.
          </small>
        )
      )}
    </div>
  )
}
