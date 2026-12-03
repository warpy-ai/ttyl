// Projects and artifacts: a steady team per project with its imported
// backlog (DESIGN.md, "Import sheet" and "Project view"), and a doc a mate
// published, open beside its chat.

import { useState } from 'react'
import { t, tn, tx } from '@/i18n.ts'
import { Ai, ICONS, Tile, tint } from './kit.tsx'
import { DocsThread, mateOf, Pane, PROJECTS } from './window.tsx'

type Found = { name: string; repo?: string; dir: string; sessions: number; by: [agent: string, n: number][]; on: boolean }

const FOUND: Found[] = [
  { name: 'ttyl', repo: 'warpy-ai/ttyl', dir: '~/code/ttyl', sessions: 64, by: [['claude', 41], ['codex', 23]], on: true },
  { name: 'site', repo: 'acme/site', dir: '~/code/site', sessions: 9, by: [['gemini', 9]], on: true },
  { name: 'notes', dir: '~/notes', sessions: 38, by: [['cursor', 30], ['opencode', 8]], on: true },
  { name: 'scratch', dir: '~/scratch', sessions: 3, by: [['claude', 3]], on: false },
]

function ImportSheet() {
  const picked = FOUND.filter((f) => f.on).length
  return (
    <div className="sheet imp">
      <div className="sh">
        <b>{t('Import projects')}</b>
        <span className="cnt">⌘K › {t('Import projects…')}</span>
      </div>
      {FOUND.map((f) => (
        <div key={f.name} className="irow">
          <span className={f.on ? 'tick' : 'tick off'}>{f.on && ICONS.check}</span>
          <div className="nm">
            <b>{f.name}</b>
            {f.repo && <span className="mono">{f.repo}</span>}
            <div>
              {f.dir} · {tn(f.sessions, '{n} session in the last 30 days', '{n} sessions in the last 30 days')}
            </div>
          </div>
          <div className="marks">
            {f.by.map(([a, n]) => (
              <span key={a}>
                <Ai id={a} />
                {n}
              </span>
            ))}
          </div>
        </div>
      ))}
      <div className="asking">
        <i className="pulse" />
        {t('asking Antigravity and Cursor…')}
      </div>
      <div style={{ display: 'flex' }}>
        <span className="btn-a sm go">{tn(picked, 'Import {n} project', 'Import {n} projects')} ⏎</span>
      </div>
    </div>
  )
}

const BACKLOG: [agent: string, title: string, age: string][] = [
  ['codex', t('Migrate the settings store'), '3d'],
  ['claude', t('Receipt PDF fonts'), '6d'],
  ['gemini', t('Docs search index'), t('2w')],
]

/** A session in the project's journal: the mate who worked it, and whether it's still open. */
const SESSIONS: [mate: string, title: string, current: boolean, age?: string][] = [
  ['eng', t('Push the receipts branch'), true],
  ['code', t('Billing view polish'), false, '2h'],
  ['docs', t('Token refresh plan'), true],
  ['eng', t('Router fallback to the lead'), false, '3d'],
  ['web', t('Contact form spam'), false, '5d'],
]

function ProjectView() {
  const roster = PROJECTS[0]!.mates
  return (
    <div className="sheet">
      <div className="sh">
        <b>ttyl</b>
        <span className="mono">~/code/ttyl</span>
        <span className="cnt">{t('{mates} mates · {backlog} in backlog · {sessions} sessions', { mates: roster.length, backlog: BACKLOG.length, sessions: 12 })}</span>
      </div>
      <div className="pcols">
        <div className="pcol">
          <h5>
            {t('Roster')} <span>{roster.length}</span>
          </h5>
          {roster.map((m, i) => (
            <div key={m.id} className="prow">
              <span className="k">⌘{i + 1}</span>
              <Tile m={m} bare />
              <span className="tt">
                <span>
                  #{m.n} {m.id}
                  {m.lead && <span className="lead">{t('lead')}</span>}
                </span>
                <span className="s2">{m.sess}</span>
              </span>
              <Ai id={m.agent} />
            </div>
          ))}
        </div>
        <div className="pcol on">
          <h5>
            {t('Backlog')} <span>{BACKLOG.length}</span>
          </h5>
          {BACKLOG.map(([a, title, age], i) => (
            <div key={title} className={i === 0 ? 'prow cur' : 'prow'}>
              <span className="chipa">{a}</span>
              <span className="tt">
                <span>{title}</span>
                <span className="s2">{age}</span>
              </span>
            </div>
          ))}
          <div className="prow" style={{ color: 'var(--faint)', fontSize: 11.5 }}>
            {t('⏎ picks it up · 1–9 for a mate')}
          </div>
        </div>
        <div className="pcol sessions">
          <h5>
            {t('Sessions')} <span>12</span>
          </h5>
          {SESSIONS.map(([id, title, current, age]) => {
            const m = mateOf(id)
            return (
              <div key={title} className="prow">
                <Tile m={m} bare />
                <span className="tt">
                  <span>{title}</span>
                  <span className="s2">
                    #{m.n} {m.id} · {current ? t('current') : age ? `${t('done')} · ${age}` : t('done')}
                  </span>
                </span>
                {current && (
                  <span className="green" style={{ fontSize: 11 }}>
                    {t('current')}
                  </span>
                )}
              </div>
            )
          })}
        </div>
      </div>
      <div className="sf">{t('⇥ columns · ↑↓ rows · ⏎ picks up · ⌘⇧L makes a mate lead · Esc closes')}</div>
    </div>
  )
}

export function Projects() {
  return (
    <section className="sec" id="projects" style={tint(1)}>
      <div className="head2">
        <p className="claim">
          {tx('{lead} Projects have no cap. Each keeps a few mates with roles, their own memory and a journal of the sessions they worked on.', {
            lead: <b>{t('A steady team for each project.')}</b>,
          })}
        </p>
        <div className="notes">
          <p className="note">
            {tx("{lead} ttyl finds your past sessions in Claude Code, Codex, Gemini CLI and the ACP agents, and files them in each project's backlog.", {
              lead: <b>{t('Bring the work you already did.')}</b>,
            })}
          </p>
          <p className="note">
            {tx('{lead} Continuing a session from the backlog resumes the real session in the agent that ran it.', {
              lead: <b>{t('Pick one up where it stopped.')}</b>,
            })}
          </p>
        </div>
      </div>
      <div className="pvis">
        <ImportSheet />
        <ProjectView />
      </div>
    </section>
  )
}

type View = 'preview' | 'source' | 'changes'

function DocPanel() {
  const [view, setView] = useState<View>('preview')
  const views: [View, string][] = [
    ['preview', t('Preview')],
    ['source', t('Source')],
    ['changes', t('Changes')],
  ]
  return (
    <aside className="side">
      <div className="stabs">
        <span className="stab on">
          {ICONS.doc}
          {t('Token refresh plan')}
        </span>
      </div>
      <div className="sbar">
        <span className="vm">v2 {ICONS.chev}</span>
        <span className="seg">
          {views.map(([k, label]) => (
            <button key={k} type="button" className={view === k ? 'on' : ''} onClick={() => setView(k)}>
              {label}
            </button>
          ))}
        </span>
      </div>
      {view === 'preview' && (
        <div
          className="sdoc md"
          dangerouslySetInnerHTML={{
            __html: t(
              '<h3>Token refresh plan</h3><p>Refresh moves out of <code>auth.rs</code> into the session store, so every caller gets a fresh token without asking.</p><h4>Steps</h4><ul><li><code>Session::token()</code> refreshes 120 s before expiry</li><li>After sleep, refresh waits for the network</li><li>The old <code>auth::refresh</code> forwards to it</li></ul><h4>Open questions</h4><ul><li>Retry a failed refresh once?</li></ul>',
            ),
          }}
        />
      )}
      {view === 'source' && (
        <div className="sdoc">
          <div className="src">
            {t(
              '# Token refresh plan\n\nRefresh moves out of `auth.rs` into the\nsession store, so every caller gets a fresh\ntoken without asking.\n\n## Steps\n\n- `Session::token()` refreshes 120 s before expiry\n- After sleep, refresh waits for the network\n- The old `auth::refresh` forwards to it\n\n## Open questions\n\n- Retry a failed refresh once?',
            )}
          </div>
        </div>
      )}
      {view === 'changes' && (
        <div className="sdoc">
          <div
            className="dl"
            dangerouslySetInnerHTML={{
              __html: t(
                ' # Token refresh plan\n \n ## Steps\n \n<span class="r">- `Session::token()` refreshes 60 s before expiry</span>\n<span class="a">+ `Session::token()` refreshes 120 s before expiry</span>\n<span class="a">+ After sleep, refresh waits for the network</span>\n  - The old `auth::refresh` forwards to it\n \n ## Open questions\n \n  - Retry a failed refresh once?',
              ),
            }}
          />
        </div>
      )}
    </aside>
  )
}

export function Artifacts() {
  return (
    <section className="sec" id="artifacts" style={tint(3)}>
      <div className="head2">
        <p className="claim">
          {tx('{lead} Any mate, on any agent, can publish a file as an artifact. It opens beside the chat, keeps every version and shows what changed between two.', {
            lead: <b>{t('Ask for a doc, get a doc.')}</b>,
          })}
        </p>
        <div>
          <p className="note">{t('Artifacts open on the Mac and on the iPhone. A mate checks a page in a preview before it publishes it.')}</p>
          <div className="kinds">
            {['doc', 'table', 'diagram', 'page', 'code', 'image'].map((k) => (
              <span key={k}>{k}</span>
            ))}
          </div>
        </div>
      </div>
      <div className="avis">
        <Pane m={mateOf('docs')} focus side={<DocPanel />}>
          <DocsThread open />
        </Pane>
      </div>
    </section>
  )
}
