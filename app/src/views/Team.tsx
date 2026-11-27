// The Team tab: the coding team (pm, eng, review) pointed at one repository,
// what each role still needs, the pm's triage routine, and recent runs
// (docs/SPEC.md, "Coding team").

import { useEffect, useState } from 'react'
import { FolderOpen } from 'lucide-react'
import type { Bridge } from '../lib/bridge.ts'
import { appName } from '../lib/integrations.ts'
import { phaseText, runChain, runTitle } from '../lib/team.ts'
import type { FactoryView, RoutineView, RunView } from '../lib/types.ts'
import type { RepoChoice } from '../lib/workspace-form.ts'
import { IntegrationsList } from './Integrations.tsx'
import { TeamActivity } from '../components/TeamActivity.tsx'
import { resolveRepos } from './NewWorkspace.tsx'
import { RepoPicker } from './WorkspaceFields.tsx'

const err = (e: unknown) => String((e as Error).message ?? e)

const NAMES: Record<string, string> = { linear: 'Linear', github: 'GitHub' }

/** How a run goes, step by step, so the tab explains itself. */
const FLOW: { who: string; what: string }[] = [
  { who: 'You', what: 'Give pm an issue or an idea' },
  { who: 'pm', what: 'Writes a short spec and hands it to eng' },
  { who: 'eng', what: 'Builds it in its own worktree and opens a PR' },
  { who: 'review', what: 'Checks the PR and asks you to merge' },
]

export function TeamTab({ bridge }: { bridge: Bridge }) {
  const [team, setTeam] = useState<FactoryView | null>(null)
  const [routine, setRoutine] = useState<RoutineView | null>(null)
  const [runs, setRuns] = useState<RunView[]>([])
  const [choice, setChoice] = useState<RepoChoice[]>([])
  const [editing, setEditing] = useState(false)
  const [connect, setConnect] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  // Bumped on each reload, so the activity graph refreshes with the runs.
  const [version, setVersion] = useState(0)

  const reload = async () => {
    try {
      const t = await bridge.api<FactoryView>('GET', '/v1/factory')
      setTeam(t)
      const [rs, routines] = await Promise.all([
        bridge.api<RunView[]>('GET', '/v1/runs?limit=5&team=true'),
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
    if (busy || !choice.length) return
    setBusy('Setting up…')
    setError(null)
    try {
      // A GitHub repository is cloned first, like the New workspace form.
      const [path] = await resolveRepos(bridge, choice, setBusy)
      setBusy('Setting up…')
      setTeam(await bridge.api<FactoryView>('POST', '/v1/factory', { repo: path }))
      setEditing(false)
      setChoice([])
      void reload()
    } catch (e) {
      setError(err(e))
    } finally {
      setBusy(null)
    }
  }

  const chooseFolder = async () => {
    const picked = await bridge.pickFolder(team?.repo ?? undefined).catch(() => null)
    if (!picked) return
    const info = await bridge.inspectFolder(picked).catch(() => null)
    if (info && !info.git) return setError(`${picked} isn't a git checkout`)
    setError(null)
    setChoice([{ kind: 'local', path: picked }])
  }

  if (!team) return <div className="manage-body">{error && <div className="manage-error">{error}</div>}</div>

  const ready = team.repo && team.roles.every((r) => r.installed && r.missing.length === 0)
  return (
    <div className="manage-body team">
      <p className="dim intro">
        Three mates that ship code in one repository. You hand pm the work; the only step that needs you again is the
        merge.
      </p>
      <ol className="team-flow" aria-label="How a run goes">
        {FLOW.map((s, i) => (
          <li key={s.who}>
            <span className="n">{i + 1}</span>
            <b className={s.who === 'You' ? '' : 'mono'}>{s.who}</b>
            <span className="dim">{s.what}</span>
          </li>
        ))}
      </ol>

      {!team.repo || editing ? (
        <form
          className="team-setup"
          onSubmit={(e) => {
            e.preventDefault()
            void setup()
          }}
        >
          <div className="team-heading dim">{team.repo ? 'Switch the repository' : 'Which repository should the team work in?'}</div>
          <div className="team-pick">
            <RepoPicker bridge={bridge} value={choice} onChange={(next) => setChoice(next.slice(-1))} folder="" folderInfo={null} max={1} />
            <button type="button" className="btn" onClick={() => void chooseFolder()}>
              <FolderOpen size={13} aria-hidden />
              Choose folder…
            </button>
          </div>
          <div className="team-setup-foot">
            <small className="dim">
              {choice[0]?.kind === 'github'
                ? `ttyl clones ${choice[0].full_name} into ~/ttyl/repos first.`
                : choice.length
                  ? 'pm, eng and review get set up for this checkout.'
                  : 'Pick one from the list, or choose its folder on this Mac.'}
            </small>
            {team.repo && (
              <button type="button" className="btn" onClick={() => setEditing(false)}>
                Cancel
              </button>
            )}
            <button className="btn primary" type="submit" disabled={!!busy || !choice.length}>
              {busy ?? (team.repo ? 'Switch' : 'Set up the team')}
            </button>
          </div>
        </form>
      ) : (
        <div className="team-repo">
          <span className="dim">Working on</span> <span className="mono">{team.repo}</span>
          <button
            className="link"
            onClick={() => {
              setChoice([])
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

      {team.repo && routine && (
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
                <span className="dim">
                  <span className="mono chain">{runChain(r)}</span> · {phaseText(r)}
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : (
        team.repo && (
          <div className="team-start">
            <b>{ready ? 'Ready for a first run.' : 'Almost ready.'}</b>{' '}
            <span className="dim">
              {ready ? 'Message pm with an issue or an idea, like ' : 'Connect what each mate needs above, then message pm, like '}
              <span className="mono">@pm take LIN-42</span> or <span className="mono">@pm add a CSV export to reports</span>.
              Runs show up here.
            </span>
          </div>
        )
      )}
    </div>
  )
}
