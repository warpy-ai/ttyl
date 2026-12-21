// "Router" in settings: which agent and model pick the mate for a message
// with no target (docs/PROJECTS-PHASE-4.md, 4.4). Auto, or one installed
// agent's model; the row under it says how fast that model answers against
// the router's 10-second wait, and whether its calls stay in the agent's
// own history.

import { useEffect, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { loadAgents, routerAgentNotice, routerAgents, say, useAgents, type AgentView } from '../lib/agents.ts'
import type { RouterPick, RouterView } from '../lib/types.ts'
import { t } from '../lib/i18n/index.ts'
import { Card, Menu, Page, Row, Section, Seg, Switch } from '../components/SettingsKit.tsx'

/** The router waits this long for its answer. */
const WAIT_MS = 10_000
/** An agent's time reads as slow from here: half the wait and up. */
const SLOW_MS = WAIT_MS / 2

/** "Claude Code · Haiku 5.5", or the lead's agent. */
export function pickLabel(p: RouterPick | null, agents: AgentView[]): string {
  if (!p) return t("each project's lead's agent, on its fastest model")
  const a = agents.find((x) => x.id === p.agent)
  return `${a?.label ?? p.agent} · ${modelLabel(p, a)}`
}

/** The pick's model alone, "Haiku 5.5": what "Now:" says. */
const modelLabel = (p: RouterPick, a?: AgentView) => (p.model ? say(a?.models.find((m) => m.id === p.model)?.label ?? p.model) : t('its default model'))

/** How fast the pick's agent answers against the wait, and whether its calls stay in its own history. */
function pickNotes(p: RouterPick | null, view: RouterView, agents: AgentView[]): string {
  if (!p) return ''
  const ms = view.answer_ms[p.agent]
  const s = ms == null ? '' : String(Math.round(ms / 100) / 10)
  const a = agents.find((x) => x.id === p.agent)
  return [
    ms == null ? null : ms >= SLOW_MS ? t('Answers in about {s} s, close to the 10-second wait.', { s }) : t('Answers in about {s} s.', { s }),
    t('The wait before a message goes to the mate you messaged last is 10 seconds.'),
    a?.keeps_history ? t("Each call stays in {agent}'s own history.", { agent: a.label }) : null,
  ]
    .filter(Boolean)
    .join(' ')
}

const key = (p: RouterPick) => `${p.agent}\n${p.model ?? ''}`

export function RouterSettings({ bridge }: { bridge: Bridge }) {
  const agents = useAgents()
  const [view, setView] = useState<RouterView | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void loadAgents(bridge)
    bridge.api<RouterView>('GET', '/v1/router').then(setView, (e) => setError(String((e as Error).message ?? e)))
  }, [bridge])

  /** Saves `body`; on failure what shows goes back to `before` and says why. */
  const patch = (body: { pick?: RouterPick | null; ask?: boolean }, before = view) => {
    setError(null)
    bridge.api<RouterView>('PATCH', '/v1/router', body).then(setView, (e) => {
      setView(before)
      setError(String((e as Error).message ?? e))
    })
  }
  const choose = (pick: RouterPick | null) => patch({ pick })
  const picks = routerAgents(agents)
    .filter((a) => a.installed)
    .flatMap((a) => a.models.map((m) => ({ pick: { agent: a.id, model: m.id } as RouterPick, label: `${a.label} · ${say(m.label)}` })))
  const now = view ? (view.pick ?? view.auto) : null
  const unavailable = routerAgentNotice(agents)
  const modelHint = [t('Auto picks a fast model whose calls leave no history.'), unavailable].filter(Boolean).join(' ')

  return (
    <Page title={t('Captain')}>
      <p className="set-intro">{t('The Captain reads a message with no mate named and decides which mate should get it.')}</p>
      {error && <p className="set-error">{error}</p>}
      {view && (
        <>
          <Section title={t('Captain model')}>
            <Card>
              <Row title={t('Model')} hint={modelHint}>
                <Seg
                  value={view.pick ? 'pick' : 'auto'}
                  label={t('Captain model')}
                  options={[
                    { value: 'auto', label: t('Auto') },
                    { value: 'pick', label: t('Pick one'), title: picks.length === 0 ? unavailable ?? t('No agent is installed.') : undefined },
                  ]}
                  onChange={(v) => {
                    const first = view.auto ?? picks[0]?.pick
                    if (v === 'auto') choose(null)
                    else if (first) choose(first)
                  }}
                />
              </Row>
              <Row title={t('Now: {pick}', { pick: now ? modelLabel(now, agents.find((a) => a.id === now.agent)) : pickLabel(null, agents) })} hint={pickNotes(now, view, agents)}>
                {view.pick && (
                  <Menu
                    value={key(view.pick)}
                    label={t('Captain model')}
                    options={[
                      ...picks.map((p) => ({ value: key(p.pick), label: p.label })),
                      ...(picks.some((p) => key(p.pick) === key(view.pick!)) ? [] : [{ value: key(view.pick), label: pickLabel(view.pick, agents) }]),
                    ]}
                    onChange={(v) => {
                      const [agent, model] = v.split('\n') as [string, string]
                      choose({ agent, model: model || null })
                    }}
                  />
                )}
              </Row>
            </Card>
          </Section>
          <Section title={t('When it is not sure')}>
            <Card>
              <Row title={t('Ask me which mate')} hint={t('Otherwise the message goes to the mate you messaged last.')}>
                <Switch on={!!view.ask} onChange={(ask) => (setView({ ...view, ask }), patch({ ask }, view))} label={t('Ask me which mate')} />
              </Row>
            </Card>
          </Section>
        </>
      )}
    </Page>
  )
}
