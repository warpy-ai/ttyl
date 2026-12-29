import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { act, useState } from 'react'
import { Card, Menu, Page, Row, Section, Seg, Switch } from '../components/SettingsKit.tsx'
import { Manage, NAV } from '../views/Manage.tsx'
import { SettingsWindow } from '../views/SettingsWindow.tsx'
import type { Bridge, ManageTab, Shell } from './bridge.ts'
import { createDemoBridge } from './demo.ts'
import { hex, NATIVE_TABS, NativeReader, type NativeAct, type NativeItem, type NativePage, type NativeRow, type NativeView } from './nativeSettings.ts'
import { createRoot, isolate } from './testing.ts'

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())
isolate()

const settle = (ms = 30) => act(async () => void (await new Promise((r) => setTimeout(r, ms))))

async function mount(node: React.ReactNode) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(node))
  return host
}

const rows = (p: NativePage): NativeRow[] => (p.blocks ?? []).flatMap((b) => (b.kind === 'section' ? b.rows : []))
const items = (p: NativePage): NativeItem[] => [
  ...p.actions,
  ...(p.blocks ?? []).flatMap((b) => (b.kind === 'section' ? [...b.head, ...b.rows.flatMap((r) => r.items)] : [])),
]

/** One of every control a page may hold. */
function Sample() {
  const [on, setOn] = useState(false)
  const [size, setSize] = useState('s')
  const [name, setName] = useState('ttyl')
  return (
    <Page title="Sample" actions={<button className="btn">New</button>}>
      <p className="set-intro">What it is.</p>
      <p className="set-error">It broke.</p>
      <Section title={<>Size <Seg value={size} label="Size" options={[{ value: 's', label: 'Small' }, { value: 'l', label: 'Large' }]} onChange={setSize} /></>}>
        <Card>
          <Row title="Sound" hint="A soft pop.">
            <Switch on={on} label="Sound" onChange={setOn} />
          </Row>
          <Row title="Model">
            <Menu value={size} label="Model" options={[{ value: 's', label: 'Small' }, { value: 'l', label: 'Large' }]} onChange={setSize} />
            <button className="btn danger">Remove</button>
            <span className="mono dim">1.2</span>
          </Row>
          <form className="set-row" onSubmit={(e) => e.preventDefault()}>
            <input value={name} aria-label="Name" placeholder="a name" onChange={(e) => setName(e.target.value)} />
            <button className="btn pri" type="submit">
              Save
            </button>
          </form>
          <div className="set-row">
            <span className="look-chip">
              <span style={{ background: '#3d6ef5' }} />
            </span>
            <span role="img" aria-label="Code" dangerouslySetInnerHTML={{ __html: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"></svg>' }} />
          </div>
        </Card>
        <p className="set-note">A note.</p>
      </Section>
    </Page>
  )
}

describe('a page as the Mac window reads it', () => {
  test('every kind of control, as the Swift side is tested to read it', async () => {
    const host = await mount(<Sample />)
    const page = new NativeReader().read(host, true)
    const view: NativeView = {
      tab: 'general',
      tabs: [{ tab: 'general', label: 'General', words: ['Language'] }, { tab: 'router', label: 'Captain', words: [], svg: '<svg/>' }],
      words: { search: 'Search settings', nothing: 'Nothing matches', back: 'Back', forward: 'Forward', daemon: 'Running' },
      connected: true,
      scheme: 'auto',
      page,
    }
    // src-tauri/src/native_settings.rs decodes this file. After a change here: UPDATE=1 bun test nativeSettings
    const file = new URL('../../src-tauri/swift/page.json', import.meta.url)
    const said = `${JSON.stringify(view, null, 2)}\n`
    if (process.env.UPDATE) await Bun.write(file, said)
    expect(said).toBe(await Bun.file(file).text())
    expect(items(page).map((i) => i.kind).sort()).toEqual(['button', 'button', 'button', 'choice', 'colors', 'field', 'image', 'menu', 'switch', 'text'])
  })

  test('what the owner does there happens on the page', async () => {
    const heard: string[] = []
    const host = await mount(<Sample />)
    const reader = new NativeReader()
    const read = () => reader.read(host, true)
    const find = <K extends NativeItem['kind']>(kind: K) => items(read()).find((i) => i.kind === kind) as Extract<NativeItem, { kind: K }>
    const play = (a: NativeAct) => act(async () => void reader.play(a))

    // The system can say one press twice; the switch still ends up on.
    await play({ act: 'pick', ref: find('switch').ref, value: 'on' })
    await play({ act: 'pick', ref: find('switch').ref, value: 'on' })
    expect(find('switch').on).toBe(true)
    await play({ act: 'pick', ref: find('menu').ref, value: 'l' })
    expect(find('menu').value).toBe('l')
    const size = find('choice')
    expect(size.options.find((o) => o.value === size.value)?.label).toBe('Large')
    await play({ act: 'pick', ref: size.ref, value: size.options[0]!.value })
    expect(find('menu').value).toBe('s')

    // React loaded before happy-dom here, so it hears no typing: listen on the elements.
    const input = host.querySelector('input')!
    input.addEventListener('input', () => heard.push(`typed ${input.value}`))
    input.addEventListener('focusout', () => heard.push('left'))
    input.addEventListener('keydown', (e) => heard.push(e.key))
    host.querySelector('form')!.addEventListener('submit', () => heard.push('sent'))
    const field = find('field').ref
    await play({ act: 'input', ref: field, value: 'captain' })
    await play({ act: 'escape', ref: field })
    await play({ act: 'leave', ref: field })
    await play({ act: 'enter', ref: field })
    expect(heard).toEqual(['typed captain', 'Escape', 'left', 'Enter', 'sent'])
    expect(reader.play({ act: 'press', ref: 'gone' })).toBe(false)
  })

  test('colours, however a style gives them back', () => {
    expect(hex('#3D6EF5')).toBe('#3d6ef5')
    expect(hex('rgb(61, 110, 245)')).toBe('#3d6ef5')
    expect(hex('color(srgb 1 0.5 0 / 0.4)')).toBe('#ff8000')
    expect(hex('rgba(0, 0, 0, 0)')).toBeNull()
    expect(hex('transparent')).toBeNull()
  })
})

describe('the pages the window draws', () => {
  const shows = async (tab: ManageTab) => {
    const bridge = createDemoBridge() as Bridge
    const host = await mount(<Manage bridge={bridge} tab={tab} setTab={() => {}} connected nav={false} />)
    await settle(80)
    return host
  }
  /** Each control on the page is one the window shows. */
  const whole = (host: HTMLElement) => {
    const page = new NativeReader().read(host, true)
    const read = items(page).flatMap((i) => (i.kind === 'choice' ? i.options.map((o) => o.label) : 'label' in i ? [i.label] : []))
    const opens = rows(page).filter((r) => r.opens).map((r) => r.title)
    const there = [...host.querySelectorAll<HTMLElement>('.set-page button, .set-page input:not([type=file]), .set-page select')].map((el) => {
      const words = (el.textContent ?? '').replace(/\s+/g, ' ').trim()
      const own = el.getAttribute('aria-label')
      return el.getAttribute('role') || el.matches('input, select') ? (own ?? words) : words || own!
    })
    expect([...read, ...opens].sort()).toEqual(there.sort())
    return page
  }

  for (const tab of NATIVE_TABS)
    test(`${tab} loses no control`, async () => {
      const host = await shows(tab)
      const page = whole(host)
      expect(page.title).toBe(NAV.find((n) => n.tab === tab)!.label)
      expect(page.blocks!.length).toBeGreaterThan(0)
      // What a row opens is drawn too.
      for (const b of host.querySelectorAll<HTMLElement>('.set-page [aria-expanded="false"]')) await act(async () => b.click())
      await settle()
      whole(host)
    })

  test('the shortcuts are a row each, with their keys', async () => {
    const host = await shows('general')
    await act(async () => [...host.querySelectorAll<HTMLElement>('button')].find((b) => b.textContent === 'View all')!.click())
    const page = new NativeReader().read(host, true)
    expect(rows(page).length).toBeGreaterThan(40)
    for (const li of host.querySelectorAll('.set-keys li')) expect(rows(page).some((r) => r.title === li.lastElementChild!.textContent)).toBe(true)
  })
})

test('the settings window follows its page and turns with the sidebar', async () => {
  const seen: NativeView[] = []
  let press: (a: NativeAct | { act: 'tab'; tab: ManageTab }) => void = () => {}
  const shell: Shell = {
    ...createDemoBridge(),
    nativeSettings: { show: (v) => void seen.push(v), onAct: (cb) => ((press = cb), () => {}) },
  }
  const host = await mount(<SettingsWindow shell={shell} first={{ tab: 'general' }} />)
  await settle(80)
  expect(host.querySelector('.set-side')).toBeNull()
  const last = () => seen.at(-1)!
  expect([last().tab, last().page.title]).toEqual(['general', 'General'])
  expect(last().page.blocks).not.toBeNull()

  await act(async () => press({ act: 'tab', tab: 'artifacts' }))
  await settle(80)
  // Not a form: the window shows the web page.
  expect([last().tab, last().page.title, last().page.blocks]).toEqual(['artifacts', 'Artifacts', null])
  for (const v of seen) expect(v.page.title).toBe(NAV.find((n) => n.tab === v.tab)!.label)
})
