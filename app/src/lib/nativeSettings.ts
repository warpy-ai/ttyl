// The Mac's settings window (src-tauri/swift/Settings.swift) draws the form
// pages with system controls. The pages stay the ones in views/: this reads
// a page the way VoiceOver does (its switches, radio groups, menus, fields
// and buttons), sends it to the window, and plays what the owner does there
// back on the page. Windows, Linux and the demo show the same pages as they
// are.

import type { ManageTab } from './bridge.ts'
import type { Appearance } from './theme.ts'

/** Pages that are a form from top to bottom. The others keep their web page, inside the same window. */
export const NATIVE_TABS: ReadonlySet<ManageTab> = new Set<ManageTab>(['general', 'profiles', 'look', 'voice', 'router', 'phone', 'hosts', 'about'])

export interface NativeOption {
  /** The option's own element (a radio), or its value in a menu. */
  value: string
  label: string
  /** A swatch's or a theme tile's colours, `#rrggbb`. */
  colors?: string[]
}

export type NativeItem =
  | { kind: 'switch'; ref: string; label: string; on: boolean; disabled: boolean }
  | { kind: 'choice'; ref: string; label: string; look: 'segments' | 'swatches' | 'tiles'; value: string; options: NativeOption[] }
  | { kind: 'menu'; ref: string; label: string; value: string; options: NativeOption[]; disabled: boolean }
  | { kind: 'button'; ref: string; label: string; help: string; role: 'plain' | 'primary' | 'danger' | 'link'; disabled: boolean }
  | { kind: 'field'; ref: string; label: string; value: string; placeholder: string; type: 'text' | 'password' | 'number'; disabled: boolean }
  | { kind: 'text'; ref: string; text: string; mono: boolean }
  | { kind: 'colors'; ref: string; colors: string[] }
  | { kind: 'image'; ref: string; label: string; svg: string }

export interface NativeRow {
  ref: string
  title: string
  hint: string
  /** Pressing the title opens or closes the row's details, or follows a link (`open` null). */
  opens: string | null
  open: boolean | null
  items: NativeItem[]
}

export type NativeBlock =
  | { kind: 'text'; ref: string; tone: 'plain' | 'error'; text: string }
  | { kind: 'section'; ref: string; title: string; head: NativeItem[]; rows: NativeRow[]; notes: string[] }

export interface NativePage {
  title: string
  actions: NativeItem[]
  /** Null: the page keeps its web view. */
  blocks: NativeBlock[] | null
}

/** All the window shows: its sidebar, and the page beside it. */
export interface NativeView {
  tab: ManageTab
  /** The sidebar's pages; `words` are what search finds one by besides its name. */
  tabs: { tab: ManageTab; label: string; words: string[]; svg?: string }[]
  words: { search: string; nothing: string; back: string; forward: string; daemon: string }
  connected: boolean
  scheme: Appearance['scheme']
  page: NativePage
}

/** The Mac's settings window, as its page reaches it. */
export interface NativeWindow {
  show(view: NativeView): void
  onAct(cb: (act: NativeAct | { act: 'tab'; tab: ManageTab }) => void): () => void
}

/** What the owner did in the window, on the element `ref` names. */
export type NativeAct =
  | { act: 'press'; ref: string }
  | { act: 'pick'; ref: string; value: string }
  | { act: 'input'; ref: string; value: string }
  /** Enter, Escape, or the keyboard leaving the field. */
  | { act: 'enter' | 'escape' | 'leave'; ref: string }

const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim()

/** `#rrggbb` for a colour as styles give it back, or null for one that draws nothing. */
export function hex(colour: string): string | null {
  const c = colour.trim().toLowerCase()
  if (/^#[0-9a-f]{6}$/.test(c)) return c
  const srgb = c.startsWith('color(srgb')
  if (!srgb && !/^rgba?\(/.test(c)) return null
  const n = (c.replace('color(srgb', '').match(/[\d.]+(?:e-?\d+)?/g) ?? []).map(Number)
  if (n.length < 3 || n[3] === 0) return null
  return `#${n
    .slice(0, 3)
    .map((v) => Math.min(255, Math.round(srgb ? v * 255 : v)).toString(16).padStart(2, '0'))
    .join('')}`
}

/** Reads pages and plays acts back. One per window: an element keeps its ref while it is on the page. */
export class NativeReader {
  private refs = new WeakMap<Element, string>()
  private found = new Map<string, Element>()
  private next = 1

  read(root: ParentNode, native: boolean): NativePage {
    this.found = new Map()
    const page = root.querySelector('.set-page')
    const head = page?.querySelector(':scope > .set-head')
    const actions = head ? [...head.children].filter((c) => c.tagName !== 'H1').flatMap((c) => this.items(c)) : []
    return {
      title: text(head?.querySelector('h1')),
      actions,
      blocks: native && page ? this.blocks(page) : null,
    }
  }

  /** Whether the element was still there to act on. */
  play(a: NativeAct): boolean {
    const el = this.found.get(a.ref)
    if (!el?.isConnected) return false
    switch (a.act) {
      case 'press':
        ;(el as HTMLElement).click()
        break
      case 'pick':
        if (el instanceof HTMLSelectElement) {
          el.value = a.value
          el.dispatchEvent(new Event('change', { bubbles: true }))
        } else if (el.matches('[role="switch"]')) {
          // What it should be, not a flip: the system may say one press twice.
          if (el.getAttribute('aria-checked') !== String(a.value === 'on')) (el as HTMLElement).click()
        } else (this.found.get(a.value) as HTMLElement | undefined)?.click()
        break
      case 'input':
        // The prototype's setter: React keeps its own on the element and
        // would take the event for one that changed nothing.
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, a.value)
        el.dispatchEvent(new Event('input', { bubbles: true }))
        break
      case 'enter': {
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
        const form = (el as HTMLInputElement).form
        if (form) form.requestSubmit()
        else if (el.isConnected) el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
        break
      }
      case 'escape':
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
        break
      case 'leave':
        el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    }
    return true
  }

  private ref(el: Element): string {
    let ref = this.refs.get(el)
    if (!ref) this.refs.set(el, (ref = `e${this.next++}`))
    this.found.set(ref, el)
    return ref
  }

  private blocks(page: Element): NativeBlock[] {
    const out: NativeBlock[] = []
    for (const el of page.children) {
      if (el.matches('.set-head, [data-native="skip"]')) continue
      if (el.matches('.set-sec, .set-card')) out.push(this.section(el))
      else if (text(el)) out.push({ kind: 'text', ref: this.ref(el), tone: el.matches('.set-error') ? 'error' : 'plain', text: text(el) })
    }
    return out
  }

  private section(sec: Element): NativeBlock {
    const h2 = sec.querySelector(':scope > h2')
    const head = h2 ? [...h2.querySelectorAll('[role="radiogroup"]')].flatMap((g) => this.items(g)) : []
    // The heading's words, without the control beside them.
    const words = h2?.cloneNode(true) as Element | undefined
    words?.querySelectorAll('[role="radiogroup"]').forEach((g) => g.remove())
    const rows: NativeRow[] = []
    const notes: string[] = []
    const walk = (el: Element) => {
      if (el.matches('.set-keys')) return void rows.push(...this.keys(el))
      if (el.matches('h2, [aria-hidden="true"], [data-native="skip"]')) return
      if (el.matches('p')) return void (text(el) && notes.push(text(el)))
      if (el.matches('.set-card')) return [...el.children].forEach(walk)
      const row = this.row(el)
      if (row.title || row.hint || row.items.length) rows.push(row)
    }
    ;(sec.matches('.set-card') ? [sec] : [...sec.children]).forEach(walk)
    return { kind: 'section', ref: this.ref(sec), title: text(words), head, rows, notes }
  }

  /** A place's shortcuts: its name, then a row for each key. */
  private keys(el: Element): NativeRow[] {
    const row = (of: Element, title: string, items: NativeItem[]): NativeRow => ({ ref: this.ref(of), title, hint: '', opens: null, open: null, items })
    return [
      row(el, text(el.querySelector('.set-keys-where')), []),
      ...[...el.querySelectorAll('li')].map((li) => {
        const caps = [...li.querySelectorAll('kbd')].map(text).join(' ')
        return row(li, text(li.lastElementChild), [{ kind: 'text', ref: this.ref(li.firstElementChild!), text: caps, mono: false }])
      }),
    ]
  }

  private row(el: Element): NativeRow {
    const label = el.querySelector('.set-l')
    const name = label?.querySelector(':scope > b')
    const opener = label?.querySelector(':scope > button[aria-expanded]')
    const link = name?.querySelector('button')
    const hints = label ? [...label.children].filter((c) => c.matches('.dim')) : []
    const rest = label ? [...label.children].filter((c) => c !== name && c !== opener && !hints.includes(c)) : []
    const items: NativeItem[] = []
    if (!label) items.push(...this.items(el))
    else for (const c of el.children) if (c !== label) items.push(...this.items(c))
    return {
      ref: this.ref(el),
      title: text(name ?? opener),
      hint: hints.map(text).filter(Boolean).join(' '),
      opens: opener ? this.ref(opener) : link ? this.ref(link) : null,
      open: opener ? opener.getAttribute('aria-expanded') === 'true' : null,
      items: [...items, ...rest.flatMap((c) => this.items(c))],
    }
  }

  private items(el: Element): NativeItem[] {
    const own = el.getAttribute('aria-label') ?? ''
    if (el instanceof HTMLInputElement) {
      if (el.type === 'file' || el.type === 'hidden' || el.hidden) return []
      const type = el.type === 'password' || el.type === 'number' ? el.type : 'text'
      return [{ kind: 'field', ref: this.ref(el), label: own, value: el.value, placeholder: el.placeholder, type, disabled: el.disabled }]
    }
    if (el instanceof HTMLSelectElement) {
      const options = [...el.options].map((o) => ({ value: o.value, label: text(o) }))
      return [{ kind: 'menu', ref: this.ref(el), label: own, value: el.value, options, disabled: el.disabled }]
    }
    const role = el.getAttribute('role')
    if (role === 'switch') return [{ kind: 'switch', ref: this.ref(el), label: own, on: el.getAttribute('aria-checked') === 'true', disabled: (el as HTMLButtonElement).disabled }]
    if (role === 'radiogroup') return [this.choice(el, own)]
    if (el instanceof HTMLButtonElement) {
      const c = el.classList
      return [
        {
          kind: 'button',
          ref: this.ref(el),
          label: text(el) || own,
          help: el.title || own,
          role: c.contains('pri') || c.contains('primary') ? 'primary' : c.contains('danger') || c.contains('danger-text') ? 'danger' : c.contains('link') ? 'link' : 'plain',
          disabled: el.disabled,
        },
      ]
    }
    if (el.matches('.look-chip')) {
      const colour = hex(getComputedStyle(el.firstElementChild ?? el).backgroundColor)
      return colour ? [{ kind: 'colors', ref: this.ref(el), colors: [colour] }] : []
    }
    const ansi = [...el.children].filter((c) => c.matches('.look-ansi')).map((c) => hex(c.getAttribute('title') ?? ''))
    if (ansi.length) {
      const name = text([...el.children].find((c) => !c.matches('.look-ansi')))
      return [
        { kind: 'text', ref: this.ref(el.firstElementChild!), text: name, mono: false },
        { kind: 'colors', ref: this.ref(el), colors: ansi.filter((c) => c !== null) },
      ]
    }
    if (role === 'img') {
      const svg = el.querySelector('svg')
      return svg ? [{ kind: 'image', ref: this.ref(el), label: own, svg: svg.outerHTML }] : []
    }
    if (el.getAttribute('aria-hidden') === 'true' || el.tagName.toLowerCase() === 'svg') return []
    if ([...el.querySelectorAll('button, input, select, [role], .look-chip, .look-ansi')].length) return [...el.children].flatMap((c) => this.items(c))
    return text(el) ? [{ kind: 'text', ref: this.ref(el), text: text(el), mono: el.matches('.mono') }] : []
  }

  private choice(el: Element, label: string): NativeItem {
    const radios = [...el.querySelectorAll('[role="radio"]')]
    const tiles = radios.some((r) => r.matches('.look-tile'))
    const swatches = radios.some((r) => r.matches('.swatch'))
    const options = radios.map((r): NativeOption => {
      const o = { value: this.ref(r), label: r.getAttribute('aria-label') ?? text(r) }
      const style = (tiles ? r.querySelector<HTMLElement>('.look-preview') : (r as HTMLElement))?.style
      const names = tiles ? ['--window-bg', '--card', '--text', '--text-dim', '--accent'] : swatches ? ['--swatch'] : []
      if (!style || !names.length) return o
      return { ...o, colors: names.map((n) => hex(style.getPropertyValue(n)) ?? '') }
    })
    const on = radios.findIndex((r) => r.getAttribute('aria-checked') === 'true')
    return { kind: 'choice', ref: this.ref(el), label, look: tiles ? 'tiles' : swatches ? 'swatches' : 'segments', value: options[on]?.value ?? '', options }
  }
}

/**
 * Sends the page under `root` whenever it changes; `native` says whether
 * the window draws it. Returns how to stop, and how to play an act.
 */
export function followPage(root: HTMLElement, native: () => boolean, send: (page: NativePage) => void) {
  const reader = new NativeReader()
  let last = ''
  let due: ReturnType<typeof setTimeout> | null = null
  const flush = () => {
    due = null
    const page = reader.read(root, native())
    const said = JSON.stringify(page)
    if (said !== last) send(page)
    last = said
  }
  const soon = () => (due ??= setTimeout(flush, 0))
  const watch = new MutationObserver(soon)
  watch.observe(root, { subtree: true, childList: true, characterData: true, attributes: true })
  soon()
  return {
    stop: () => {
      watch.disconnect()
      if (due) clearTimeout(due)
    },
    play: (act: NativeAct) => {
      reader.play(act)
      // A choice the page refused changes nothing there, and the window
      // already shows it: say again what the page holds.
      last = ''
      soon()
    },
  }
}
