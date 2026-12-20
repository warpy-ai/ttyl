import { describe, expect, test } from 'bun:test'
import { setAgents } from './agents.ts'
import { route, routedTo, routeKeysLive, routeLine, ROUTE_KEYS_MS, switchTo, toRequest, type Target } from './routing.ts'
import { chipped, givable, offerLine, proposalKey, proposalLine, shownProposal, withProposal } from './routing.ts'
import type { MateView } from './types.ts'

function c(number: number, name: string | null): MateView {
  return {
    id: `c${number}`,
    number,
    name,
    profile: 'default',
    slot: number - 1,
    status: 'waiting',
    status_note: null,
    suggested_name: null,
    unread: 0,
    window: null,
    created_at: 0,
    status_since: 0,
  }
}

const open = [c(1, 'research'), c(2, 'code'), c(3, null), c(4, 'note')]

describe('mentions', () => {
  test('by number, name and several', () => {
    const r = route('@2 @research run the tests', open)
    expect(r.source).toBe('mention')
    expect(r.targets).toEqual([
      { kind: 'mate', id: 'c2' },
      { kind: 'mate', id: 'c1' },
    ])
    expect(r.text).toBe('run the tests')
  })

  test('@all', () => {
    expect(route('@all status?', open).targets).toEqual([{ kind: 'all' }])
  })

  test('@all with nobody open starts a new mate', () => {
    const r = route('@all hello', [])
    expect(r.targets).toEqual([])
    expect(r.text).toBe('hello')
  })

  test('unknown name creates a named mate', () => {
    const r = route('@invoices sort these', open)
    expect(r.targets).toEqual([{ kind: 'new', name: 'invoices' }])
    expect(toRequest(r).new_name).toBe('invoices')
  })

  test('@name:N starts the new mate in workspace N', () => {
    const r = route('@pam:2 watch the heater', open)
    expect(r.targets).toEqual([{ kind: 'new', name: 'pam', workspace: 2 }])
    expect(r.text).toBe('watch the heater')
    const req = toRequest(r, 4)
    expect([req.new_name, req.new_workspace]).toEqual(['pam', 2])
    // No cap: any number.
    const far = route('@pam:12 watch the heater', open)
    expect(far.targets).toEqual([{ kind: 'new', name: 'pam', workspace: 12 }])
    expect(far.text).toBe('watch the heater')
    // There's no workspace 0, so it stays text.
    expect(route('@pam:0 hi', open).targets.some((t) => t.kind === 'new' && t.workspace === 0)).toBe(false)
  })

  test('@name:N reaches an open mate of that name wherever it is', () => {
    const r = route('@research:2 hi', open)
    expect(r.targets).toEqual([{ kind: 'mate', id: 'c1' }])
    expect(r.text).toBe('hi')
  })

  test('mention beats sticky for this message', () => {
    const r = route('@code hi', open, [{ kind: 'mate', id: 'c1' }])
    expect(r.targets).toEqual([{ kind: 'mate', id: 'c2' }])
  })

  test('mentions are case-insensitive', () => {
    expect(route('@Research hi', open).targets).toEqual([{ kind: 'mate', id: 'c1' }])
  })
})

describe('@call', () => {
  test('on its own it starts the call, before any mate routing, and reaches no mate', () => {
    for (const line of ['@call', '  @Call ', '@call\n']) {
      const r = route(line, open, [{ kind: 'mate', id: 'c1' }])
      expect(r.mode).toBe('call')
      expect(r.targets).toEqual([])
    }
    // Even with a mate named call from before the name was reserved.
    expect(route('@call', [...open, c(5, 'call')]).mode).toBe('call')
    expect(route('@unhinged', open).mode).toBe('unhinged')
    expect(route('@UNHINGED ', open).mode).toBe('unhinged')
  })

  test('with more after it, or sent literally, it is no mode', () => {
    expect(route('@call me later', open).mode).toBeUndefined()
    expect(route('\\@call', open).mode).toBeUndefined()
    expect(route('@research @call', open).mode).toBeUndefined()
  })
})

describe('leading names', () => {
  test('comma or colon', () => {
    expect(route('research, find the latest Tauri release', open)).toMatchObject({
      targets: [{ kind: 'mate', id: 'c1' }],
      text: 'find the latest Tauri release',
      source: 'leading',
    })
    expect(route('code: fix it', open).targets).toEqual([{ kind: 'mate', id: 'c2' }])
  })

  test('several leading names', () => {
    expect(route('research, code: look', open).targets).toEqual([
      { kind: 'mate', id: 'c1' },
      { kind: 'mate', id: 'c2' },
    ])
  })

  test('ordinary sentences are left alone', () => {
    const r = route('Well, that went fine', open)
    expect(r.source).toBe('none')
    expect(r.text).toBe('Well, that went fine')
  })

  test('a name that is also a word routes, unless escaped', () => {
    expect(route('note, buy milk', open).targets).toEqual([{ kind: 'mate', id: 'c4' }])
    const escaped = route('\\note, buy milk', open)
    expect(escaped.targets).toEqual([])
    expect(escaped.text).toBe('note, buy milk')
    expect(route(' note, buy milk', open).targets).toEqual([])
  })

  test('no comma is not a leading name when typing', () => {
    expect(route('research check my PRs', open).source).toBe('none')
  })
})

describe('voice', () => {
  const v = { voice: true }
  test('name without a comma, after hey', () => {
    expect(route('Hey research check my PRs', open, [], v)).toMatchObject({
      targets: [{ kind: 'mate', id: 'c1' }],
      text: 'check my PRs',
    })
  })
  test('everyone means all', () => {
    expect(route('everyone, what are you doing', open, [], v).targets).toEqual([{ kind: 'all' }])
  })
  test('numbers as words', () => {
    expect(route('number three stop', open, [], v).targets).toEqual([{ kind: 'mate', id: 'c3' }])
    expect(route('two run it', open, [], v).targets).toEqual([{ kind: 'mate', id: 'c2' }])
  })
  test('number words do nothing when typed', () => {
    expect(route('two, run it', open).source).toBe('none')
  })
})

describe('sticky and none', () => {
  test('sticky target applies with no mention', () => {
    expect(route('and tomorrow?', open, [{ kind: 'mate', id: 'c3' }])).toMatchObject({
      targets: [{ kind: 'mate', id: 'c3' }],
      source: 'sticky',
    })
  })
  test('a closed sticky target is dropped', () => {
    expect(route('hi', open, [{ kind: 'mate', id: 'gone' }]).targets).toEqual([])
  })
  test('no target routes it in the project you are in', () => {
    const r = route('sort my invoices', open)
    expect(r.targets).toEqual([])
    expect(toRequest(r)).toEqual({
      targets: { all: false, ids: [], names: [] },
      text: 'sort my invoices',
      new_name: null,
      new_workspace: null,
      route: 1,
    })
    expect(toRequest(r, 3).route).toBe(3)
    // `@all` with nobody open names no one either.
    expect(toRequest(route('@all hello', []), 2)).toMatchObject({ route: 2, text: 'hello' })
  })
  test('⌘K New mate starts one, in the project you are in', () => {
    const r = route('sort my invoices', open, [{ kind: 'new', name: '' }])
    expect(r.targets).toEqual([{ kind: 'new', name: '' }])
    const req = toRequest(r, 3)
    expect(req).toEqual({
      targets: { all: false, ids: [], names: [] },
      text: 'sort my invoices',
      new_name: null,
      new_workspace: 3,
      via: 'new',
    })
    expect(toRequest(r).new_workspace).toBeNull()
  })
})

describe('inline mentions', () => {
  test('a mention mid-sentence routes to that mate', () => {
    const r = route('hi @research how is the heater today ?', open, [{ kind: 'mate', id: 'c2' }])
    expect(r.source).toBe('mention')
    expect(r.targets).toEqual([{ kind: 'mate', id: 'c1' }])
    expect(r.text).toBe('hi research how is the heater today ?')
  })

  test('by number reads as the name', () => {
    const r = route('ask @2 about it', open)
    expect(r.targets).toEqual([{ kind: 'mate', id: 'c2' }])
    expect(r.text).toBe('ask code about it')
  })

  test('an unknown name mid-sentence is plain text, not a new mate', () => {
    const r = route('ping @nobody later', open, [{ kind: 'mate', id: 'c2' }])
    expect(r.source).toBe('sticky')
    expect(r.text).toBe('ping @nobody later')
  })

  test('email addresses are not mentions', () => {
    expect(route('mail me at me@research.dev', open).source).toBe('none')
  })

  test('a leading name still wins', () => {
    const r = route('code, ask @research', open)
    expect(r.source).toBe('leading')
    expect(r.targets).toEqual([{ kind: 'mate', id: 'c2' }])
  })
})

describe('toRequest says how the targets were picked', () => {
  const via = (input: string, sticky: Target[] = [], o = open) => toRequest(route(input, o, sticky)).via

  test('a mention, at the start or mid-sentence', () => {
    expect(via('@code run the tests')).toBe('mention')
    expect(via('@all status?')).toBe('mention')
    expect(via('hi @research how is it going')).toBe('mention')
  })

  test('a leading name', () => {
    expect(via('code, run the tests')).toBe('leading')
  })

  test('the sticky target', () => {
    expect(via('and again', [{ kind: 'mate', id: 'c2' }])).toBe('sticky')
    expect(via('status?', [{ kind: 'all' }])).toBe('sticky')
  })

  test('new whenever a new mate is named', () => {
    expect(via('@invoices sort these')).toBe('new')
    expect(via('sort my invoices', [{ kind: 'new', name: '' }])).toBe('new')
  })

  test('none when ttyld routes it', () => {
    expect(via('sort my invoices')).toBeUndefined()
    expect(via('@all hello', [], [])).toBeUndefined()
  })
})

describe('routeLine', () => {
  const nameOf = (id: string) => ({ c1: '#1 pm', c2: '#2 eng' })[id] ?? id
  const decided = { id: 'rt_1', state: 'delivered' as const, workspace: 1 }

  test('routing… while ttyld decides', () => {
    expect(routeLine({ rule: 'router', id: 'rt_1', state: 'deciding', workspace: 1 }, nameOf)).toBe('routing…')
  })

  test('where it went', () => {
    expect(routeLine({ ...decided, rule: 'router', decision: { continue: { mate_id: 'c2' } } }, nameOf)).toBe('→ #2 eng')
    expect(routeLine({ ...decided, rule: 'only_mate', decision: { continue: { mate_id: 'c1' } } }, nameOf)).toBe('→ #1 pm')
    expect(
      routeLine(
        { ...decided, rule: 'router', decision: { switch_back: { mate_id: 'c2', session_id: 'se_1' } }, session_title: 'login redirect loop' },
        nameOf,
      ),
    ).toBe('→ #2 eng · ↩ resumed “login redirect loop”')
    expect(routeLine({ ...decided, rule: 'router', decision: { clear: { mate_id: 'c2', title: 'CSV export' } }, session_title: 'CSV export' }, nameOf)).toBe(
      '→ #2 eng · new session “CSV export”',
    )
    expect(routeLine({ ...decided, rule: 'lead', decision: { continue: { mate_id: 'c1' } }, why: 'timeout' }, nameOf)).toBe('→ #1 pm · lead: the Captain timed out')
    expect(routeLine({ ...decided, rule: 'lead', decision: { continue: { mate_id: 'c1' } }, why: 'no such mate' }, nameOf)).toBe('→ #1 pm · lead: no such mate')
    expect(routeLine({ ...decided, rule: 'last_used', decision: { continue: { mate_id: 'c2' } }, why: 'timeout' }, nameOf)).toBe('→ #2 eng · last used: the Captain timed out')
    expect(routeLine({ ...decided, rule: 'last_used', decision: { continue: { mate_id: 'c2' } }, why: 'error: out of quota' }, nameOf)).toBe(
      '→ #2 eng · last used: error: out of quota',
    )
    // Shown as a chip, like the Captain's own pick.
    expect(chipped({ ...decided, rule: 'last_used', decision: { continue: { mate_id: 'c2' } }, why: 'timeout' })).toBe(true)
  })

  test('a session it picked up from the backlog, and the agent it ran on', () => {
    setAgents([{ id: 'codex', label: 'Codex', maker: 'OpenAI', installed: false, effort: false, models: [] }])
    const picked = { ...decided, rule: 'router' as const, decision: { pick_up: { mate_id: 'c2', session_id: 'se_9' } }, session_title: 'login fix' }
    expect(routedTo(picked)).toBe('c2')
    expect(routeLine({ ...picked, picked_up_from: 'codex' }, nameOf)).toBe('→ #2 eng · picked up “login fix” from the backlog (Codex)')
    // An agent ttyl doesn't list keeps its id.
    expect(routeLine({ ...picked, picked_up_from: 'pi' }, nameOf)).toBe('→ #2 eng · picked up “login fix” from the backlog (pi)')
    // You gave it to another mate before eng moved in: that mate picked it up instead.
    const owner = { ...decided, rule: 'owner' as const, decision: { pick_up: { mate_id: 'c1', session_id: 'se_9' } }, reassigned_from: 'c2' }
    expect(routeLine(owner, nameOf)).toBe('→ #1 pm · reassigned from #2 eng')
    expect(routeLine({ ...picked, state: 'reassigned', reassigned_to: 'c1' }, nameOf)).toBe('reassigned to #1 pm')
  })

  test('what you did with it since', () => {
    const owner = { ...decided, rule: 'owner' as const, decision: { continue: { mate_id: 'c1' } } }
    expect(routeLine({ ...owner, reassigned_from: 'c2' }, nameOf)).toBe('→ #1 pm · reassigned from #2 eng')
    // Taken from the Captain before it picked anyone.
    expect(routeLine(owner, nameOf)).toBe('→ #1 pm · reassigned')
    const eng = { continue: { mate_id: 'c2' } }
    expect(routeLine({ ...decided, rule: 'router', state: 'reassigned', decision: eng, reassigned_to: 'c1' }, nameOf)).toBe('reassigned to #1 pm')
    expect(routeLine({ ...decided, rule: 'router', state: 'undone', decision: eng }, nameOf)).toBe('undone')
    expect(routeLine({ rule: 'router', id: 'rt_1', state: 'undone', workspace: 1 }, nameOf)).toBe('undone')
  })
})

describe('routeKeysLive', () => {
  const at = 1_000_000
  const sent = { route: { rule: 'router' as const, id: 'rt_1', state: 'delivered' as const, workspace: 1 }, at }

  test('⌘Z and ⌘R act only with the field empty, for 30 seconds after the send', () => {
    expect(routeKeysLive(sent, '', at + 1)).toBe(true)
    expect(routeKeysLive(sent, '', at + ROUTE_KEYS_MS - 1)).toBe(true)
    expect(routeKeysLive(sent, 'and also', at + 1)).toBe(false)
    expect(routeKeysLive(sent, ' ', at + 1)).toBe(false)
    expect(routeKeysLive(sent, '', at + ROUTE_KEYS_MS)).toBe(false)
    expect(routeKeysLive(null, '', at)).toBe(false)
  })

  test('while ttyld decides too, and never once it moved', () => {
    expect(routeKeysLive({ ...sent, route: { ...sent.route, state: 'deciding' } }, '', at)).toBe(true)
    expect(routeKeysLive({ ...sent, route: { ...sent.route, state: 'undone' } }, '', at)).toBe(false)
    expect(routeKeysLive({ ...sent, route: { ...sent.route, state: 'reassigned' } }, '', at)).toBe(false)
  })
})

describe('proposed mates', () => {
  const nameOf = (id: string) => ({ c1: '#1 pm', c4: '#4 billing' })[id] ?? id
  const billing = { propose: { name: 'billing', role: 'payments, Stripe webhooks' } }
  const proposed = { rule: 'router' as const, id: 'rt_1', state: 'proposed' as const, workspace: 1, decision: billing, text: 'set up Stripe webhooks' }

  test("the card's line, and the chip once you started it", () => {
    expect(proposalLine(proposed)).toBe('new mate: billing (payments, Stripe webhooks)')
    expect(proposalLine({ ...proposed, decision: { propose: { name: 'billing2', role: '' } } })).toBe('new mate: billing2')
    expect(routeLine(proposed, nameOf)).toBe('new mate: billing (payments, Stripe webhooks)')
    // A proposal has its card, not a chip; the message it delivered does.
    expect(chipped(proposed)).toBe(false)
    const started = { ...proposed, state: 'delivered' as const, decision: { propose: { ...billing.propose, mate_id: 'c4' } } }
    expect(chipped(started)).toBe(true)
    expect(routeLine(started, nameOf)).toBe('→ #4 billing · new mate')
  })

  test('the open list follows route events', () => {
    const second = { ...proposed, id: 'rt_2', workspace: 2 }
    let list = withProposal(withProposal([], proposed), second)
    expect(list.map((r) => r.id)).toEqual(['rt_1', 'rt_2'])
    // Answered: it leaves. A route that never proposed changes nothing.
    list = withProposal(list, { ...proposed, state: 'delivered' })
    expect(list.map((r) => r.id)).toEqual(['rt_2'])
    expect(withProposal(list, { rule: 'router', id: 'rt_9', state: 'delivered', workspace: 1 })).toBe(list)
  })

  test('the card shows the oldest in your project, or the one ⌘K picked', () => {
    const later = { ...proposed, id: 'rt_2' }
    const elsewhere = { ...proposed, id: 'rt_3', workspace: 2 }
    const list = [elsewhere, proposed, later]
    expect(shownProposal(list, 1, null)?.id).toBe('rt_1')
    expect(shownProposal(list, 2, null)?.id).toBe('rt_3')
    expect(shownProposal(list, 3, null)).toBe(null)
    expect(shownProposal(list, 1, 'rt_3')?.id).toBe('rt_3')
    expect(shownProposal(list, 1, 'rt_gone')?.id).toBe('rt_1')
  })

  test('⏎, Esc and 1–9 act only with the field empty', () => {
    const key = (k: string, mods: Partial<KeyboardEvent> = {}) => ({ key: k, code: /^[0-9]$/.test(k) ? `Digit${k}` : k, metaKey: false, altKey: false, ctrlKey: false, shiftKey: false, ...mods })
    expect(proposalKey(key('Enter'), '')).toBe('accept')
    expect(proposalKey(key('Escape'), '')).toBe('back')
    expect(proposalKey(key('2'), '')).toBe(2)
    expect(proposalKey(key('0'), '')).toBe(null)
    expect(proposalKey(key('e'), '')).toBe(null)
    // With text every key types, and modifiers belong to other shortcuts.
    expect(proposalKey(key('Enter'), 'and also')).toBe(null)
    expect(proposalKey(key('2'), 'x')).toBe(null)
    expect(proposalKey(key('Enter', { metaKey: true }), '')).toBe(null)
    expect(proposalKey(key('Enter', { shiftKey: true }), '')).toBe(null)
    expect(proposalKey(key('2', { altKey: true }), '')).toBe(null)
  })
})

describe('proposed teams', () => {
  const key = (k: string) => ({ key: k, code: /^[0-9]$/.test(k) ? `Digit${k}` : k, metaKey: false, altKey: false, ctrlKey: false, shiftKey: false })
  const ui = { rule: 'import' as const, id: 'rt_7', state: 'proposed' as const, workspace: 3, decision: { propose: { name: 'ui', role: "the app's views and styles" } } }

  test("the card's line names the project, and there is nothing to give", () => {
    expect(offerLine(ui, 'shop')).toBe("The import proposes a new mate for shop: ui (the app's views and styles)")
    expect(offerLine({ ...ui, decision: { propose: { name: 'ui', role: '' } } }, 'shop')).toBe('The import proposes a new mate for shop: ui')
    expect(givable(ui)).toBe(false)
    expect(givable({ ...ui, rule: 'router' })).toBe(true)
    expect(givable({ ...ui, rule: 'handoff' })).toBe(true)
  })

  test('⏎ starts it and Esc declines it, while 1–9 type', () => {
    expect(proposalKey(key('Enter'), '', false)).toBe('accept')
    expect(proposalKey(key('Escape'), '', false)).toBe('back')
    expect(proposalKey(key('2'), '', false)).toBe(null)
  })

  test('started, it leaves the list and gets no chip: nothing was sent', () => {
    const started = { ...ui, state: 'delivered' as const, decision: { propose: { ...ui.decision.propose, mate_id: 'c9' } } }
    expect(withProposal([ui], started)).toEqual([])
    expect(chipped(started)).toBe(false)
  })
})

describe('switchTo', () => {
  test('naming mates switches the sticky target to them', () => {
    expect(switchTo(route('hi @research', open))).toEqual([{ kind: 'mate', id: 'c1' }])
    expect(switchTo(route('@2 @research go', open))).toEqual([
      { kind: 'mate', id: 'c2' },
      { kind: 'mate', id: 'c1' },
    ])
    expect(switchTo(route('code, go', open))).toEqual([{ kind: 'mate', id: 'c2' }])
  })

  test('@all, new mates and sticky sends leave it alone', () => {
    expect(switchTo(route('@all status?', open))).toBeNull()
    expect(switchTo(route('@invoices hi', open))).toBeNull()
    expect(switchTo(route('go on', open, [{ kind: 'mate', id: 'c2' }]))).toBeNull()
  })
})

describe('@workspace:N', () => {
  const inWs = (m: MateView, workspace: number, parent?: string): MateView => ({ ...m, workspace, ...(parent ? { parent } : {}) })
  const mates = [inWs(c(1, 'research'), 1), inWs(c(2, 'code'), 2), inWs(c(3, null), 2), inWs(c(4, 'note'), 3), inWs(c(5, 'helper'), 2, 'c2')]
  const workspaces = [
    { n: 1, name: null },
    { n: 2, name: 'My App' },
    { n: 3, name: 'docs' },
    { n: 4, name: null },
  ]

  test('reaches every mate in that workspace only, not helpers', () => {
    const r = route('@workspace:2 run the tests', mates, [], { workspaces })
    expect(r.source).toBe('mention')
    expect(r.targets).toEqual([{ kind: 'workspace', n: 2, ids: ['c2', 'c3'] }])
    expect(r.text).toBe('run the tests')
    expect(toRequest(r)).toEqual({ targets: { all: false, ids: ['c2', 'c3'], names: [] }, text: 'run the tests', new_name: null, new_workspace: null, via: 'mention' })
  })

  test("by the workspace's name", () => {
    expect(route('@workspace:my-app hi', mates, [], { workspaces }).targets).toEqual([{ kind: 'workspace', n: 2, ids: ['c2', 'c3'] }])
    expect(route('@Workspace:DOCS hi', mates, [], { workspaces }).targets).toEqual([{ kind: 'workspace', n: 3, ids: ['c4'] }])
  })

  test('an unknown workspace name is plain text', () => {
    const r = route('@workspace:nope hi', mates, [], { workspaces })
    expect(r.source).toBe('none')
    expect(r.text).toBe('@workspace:nope hi')
  })

  test('an empty workspace starts a mate there', () => {
    const r = route('@workspace:4 set up the repo', mates, [], { workspaces })
    expect(r.targets).toEqual([{ kind: 'new', name: '', workspace: 4 }])
    expect(toRequest(r, 1)).toMatchObject({ targets: { all: false, ids: [] }, new_name: null, new_workspace: 4, via: 'new' })
  })

  test('combines with mates and dedupes', () => {
    const r = route('@workspace:2 @code @research status?', mates, [], { workspaces })
    expect(toRequest(r).targets.ids).toEqual(['c2', 'c3', 'c1'])
  })

  test('@all still reaches every workspace', () => {
    expect(toRequest(route('@all status?', mates)).targets.all).toBe(true)
  })

  test('mid-sentence', () => {
    const r = route('hey @workspace:2 rebase on main', mates, [], { workspaces })
    expect(r.targets).toEqual([{ kind: 'workspace', n: 2, ids: ['c2', 'c3'] }])
    expect(r.text).toBe('hey workspace 2 rebase on main')
  })

  test('does not switch the sticky target', () => {
    expect(switchTo(route('@workspace:2 go', mates, [], { workspaces }))).toBeNull()
  })

  test('`workspace` is not a new mate name', () => {
    expect(route('@workspace:2 go', mates, [], { workspaces }).targets.some((t) => t.kind === 'new')).toBe(false)
  })
})

describe('names repeated across workspaces', () => {
  // Each workspace's coding team has its own pm.
  const teams = [{ ...c(1, 'pm'), workspace: 2 }, { ...c(2, 'pm'), workspace: 3 }, { ...c(3, 'eng'), workspace: 3 }]

  test('a name means the mate in the workspace you are in', () => {
    expect(route('@pm take LIN-4', teams, [], { active: 3 }).targets).toEqual([{ kind: 'mate', id: 'c2' }])
    expect(route('pm, take LIN-4', teams, [], { active: 2 }).targets).toEqual([{ kind: 'mate', id: 'c1' }])
    expect(route('ask @pm about it', teams, [], { active: 3 }).targets).toEqual([{ kind: 'mate', id: 'c2' }])
  })

  test('@name:N picks that workspace, else the first one', () => {
    expect(route('@pm:2 hi', teams, [], { active: 3 }).targets).toEqual([{ kind: 'mate', id: 'c1' }])
    expect(route('@pm:4 hi', teams).targets).toEqual([{ kind: 'mate', id: 'c1' }])
    expect(route('@eng hi', teams, [], { active: 2 }).targets).toEqual([{ kind: 'mate', id: 'c3' }])
  })
})

describe('Ask me which mate', () => {
  const asking = { id: 'rt_a', rule: 'router', state: 'asking', workspace: 1, why: 'timeout', text: 'ship it' } as const

  test('an asking route waits on the card, and leaves it once you pick', () => {
    const list = withProposal([], asking)
    expect(list.map((r) => r.id)).toEqual(['rt_a'])
    expect(chipped(asking)).toBe(false)
    expect(proposalLine(asking)).toBe('which mate? The Captain couldn’t decide')
    expect(withProposal(list, { ...asking, state: 'reassigned' })).toEqual([])
  })

  test('its chip in a box reads as the question', () => {
    expect(routeLine(asking, (id) => id)).toBe('which mate? The Captain couldn’t decide')
  })
})

describe('@host (docs/HOSTS.md, "Host picker")', () => {
  const hosts = [{ id: 'linux-box', name: 'Linux Box' }]

  test('alone, it starts a new unnamed mate on that host', () => {
    const r = route('@linux-box fix the build', open, [], { hosts })
    expect(r.host).toBe('linux-box')
    expect(r.targets).toEqual([{ kind: 'new', name: '' }])
    expect(r.text).toBe('fix the build')
    expect(toRequest(r).via).toBe('new')
  })

  test('with a new name, that mate starts there', () => {
    const r = route('@linux-box @scout look around', open, [], { hosts })
    expect(r.host).toBe('linux-box')
    expect(r.targets).toEqual([{ kind: 'new', name: 'scout' }])
  })

  test("a mate's name wins over a host's, and without hosts it's a new name", () => {
    expect(route('@code hi', [...open], [], { hosts: [{ id: 'code', name: 'code' }] }).host).toBeUndefined()
    const r = route('@linux-box hi', open)
    expect(r.host).toBeUndefined()
    expect(r.targets).toEqual([{ kind: 'new', name: 'linux-box' }])
  })

  test("the host's name works too, any case", () => {
    expect(route('@linux-box hi', open, [], { hosts: [{ id: 'linux', name: 'linux-box' }] }).host).toBe('linux')
  })
})
