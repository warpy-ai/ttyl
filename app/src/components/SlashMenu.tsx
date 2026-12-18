// The slash menu a panel's input shares with the workspace bar (#780): `/`
// lists every command (ttyl's, Claude Code's, plugins'), ↑↓ move, ⇥ or ⏎
// pick, Esc shuts it and keeps what you typed. Unlike the bar's, it opens
// above the input and stays inside the panel. Commands themselves live in
// lib/commands.ts.

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { allCommands, matchCommands, onCommandsChanged, parseCommand, type CommandContext, type CommandResult } from '../lib/commands.ts'
import type { DaemonState } from '../lib/store.ts'
import { keyIndex, matches } from '../lib/keys.ts'
import { t } from '../lib/i18n/index.ts'

const NO_STATE: DaemonState = { mates: [], helpers: [], approvals: [], merges: [], connected: true, rosters: new Map() }

/** What a panel knows when a command runs; the rest of the context gets the bar's "not here" answers. */
export interface PanelCommands {
  bridge: Bridge
  /** The mates a command acts on: the box's own mate, none for the router. */
  targets: string[]
  /** Sends a raw line to those mates (commands Claude Code runs itself). */
  send(text: string): Promise<void>
  /** The panel has no mate (the router's): the commands that act on one are left out of its menu and refused if typed (#915). */
  mateless?: boolean | undefined
  /** The model picker's action: the panel's own model, `null` for its default. */
  chooseModel(model: string | null): Promise<void>
  state?: DaemonState | undefined
  workspace?: number | undefined
  /** Workspaces that exist, for /workspace <n> and remove; the panel's own when not given. */
  workspaces?: number[] | undefined
  /** Moves the window to a workspace. */
  setWorkspace?: ((n: number) => void) | undefined
  /** The hub's peers and this machine's name, for /host and /hosts. */
  hosts?: CommandContext['hosts']
  hereName?: string | undefined
  /** Opens the Hosts panel. */
  openHosts?: (() => void) | undefined
}

interface Row {
  key: string
  /** What the text becomes when the row is picked. */
  text: string
  name: string
  usage?: string | undefined
  hint?: string | undefined
}

export interface SlashMenu {
  /** The menu, to render in a `.slash-anchor` above the input; null while it is shut. */
  menu: ReactNode
  /** Offers a key to the menu; true when it took it (↑↓, ⇥, ⏎, Esc). */
  onKeyDown(e: KeyboardEvent): boolean
  /** Runs a `/command` line. False when the line isn't one, so it goes as a message. */
  run(line: string): Promise<boolean>
  /** What the last command said, until the text changes. */
  note: string | null
}

/** The shared menu for one input: its text, how to change it, and where commands act. */
export function useSlashMenu(text: string, setText: (t: string) => void, panel: PanelCommands, onError: (message: string | null) => void, focus: () => void): SlashMenu {
  const [version, bump] = useState(0)
  useEffect(() => onCommandsChanged(() => bump((v) => v + 1)), [])
  const [active, setActive] = useState(0)
  // Esc shuts the menu until the text changes.
  const [shut, setShut] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const keepNote = useRef(false)
  useEffect(() => {
    if (keepNote.current) keepNote.current = false
    else setNote(null)
  }, [text])
  const panelRef = useRef(panel)
  panelRef.current = panel

  // A command that wants one of the bar's forms: this input has none, so it says where it is.
  const formAsked = useRef<string | null>(null)
  const context = (): CommandContext => {
    const p = panelRef.current
    const ws = p.workspace ?? 1
    return {
      bridge: p.bridge,
      state: p.state ?? NO_STATE,
      targets: p.targets,
      send: p.send,
      openForm: () => void (formAsked.current = t('That form opens in the workspace bar: {key}.', { key: 'Mod+K' })),
      workspaces: p.workspaces?.length ? p.workspaces : [ws],
      active: ws,
      setWorkspace: p.setWorkspace ?? (() => {}),
      chooseModel: p.chooseModel,
      ...(p.hosts ? { hosts: p.hosts } : {}),
      ...(p.hereName ? { hereName: p.hereName } : {}),
      ...(p.openHosts ? { openHosts: p.openHosts } : {}),
    }
  }

  const commands = () => (panelRef.current.mateless ? allCommands().filter((c) => !c.needsMate) : allCommands())
  const slashName = /^\/(\S*)$/.exec(text)
  const slashArgs = /^\/(\S+)\s+([\s\S]*)$/.exec(text)
  const rows: Row[] = useMemo(() => {
    if (slashName) {
      return matchCommands(slashName[1]!.toLowerCase(), commands()).map((c) => ({ key: `cmd:${c.name}`, text: `/${c.name} `, name: `/${c.name}`, usage: c.usage, hint: c.description }))
    }
    if (slashArgs) {
      const cmd = commands().find((c) => c.name === slashArgs[1]!.toLowerCase())
      if (!cmd?.complete) return []
      const typed = slashArgs[2]!
      return cmd
        .complete(typed, context())
        .filter((a) => a.value.trim() !== typed.trim())
        .map((a) => ({ key: `arg:${a.value}`, text: `/${cmd.name} ${a.value}`, name: a.label, hint: a.hint }))
    }
    return []
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, version])

  useEffect(() => setActive(0), [rows.length])
  useEffect(() => setShut((s) => (s === text ? s : null)), [text])
  const open = rows.length > 0 && shut !== text
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    list.current?.querySelector('.row.active')?.scrollIntoView?.({ block: 'nearest' })
  }, [active, open])

  const pick = (r: Row) => {
    setText(r.text)
    focus()
  }

  return {
    menu: open ? (
      <div ref={list} className="popover slash-menu glass" role="listbox" aria-label={t('Slash commands')}>
        {rows.map((r, i) => (
          <div
            key={r.key}
            className={`row${i === active ? ' active' : ''}`}
            role="option"
            aria-selected={i === active}
            onMouseDown={(e) => {
              e.preventDefault()
              pick(r)
            }}
          >
            <span className="mono">{r.name}</span>
            {r.usage && <span className="dim mono usage">{r.usage}</span>}
            {r.hint && <span className="dim">{r.hint}</span>}
          </div>
        ))}
      </div>
    ) : null,
    onKeyDown(e) {
      if (!open) return false
      if (matches(e, 'menu-close')) return (e.preventDefault(), setShut(text), true)
      const move = keyIndex(e, 'menu-move')
      if (move >= 0) return (e.preventDefault(), setActive((a) => (a + (move === 1 ? 1 : rows.length - 1)) % rows.length), true)
      if (matches(e, 'menu-pick')) return (e.preventDefault(), pick(rows[active]!), true)
      return false
    },
    note,
    async run(line) {
      const parsed = parseCommand(line)
      if (!parsed) return false
      const cmd = allCommands().find((c) => c.name === parsed.name)
      onError(null)
      formAsked.current = null
      if (cmd?.needsMate && panelRef.current.mateless) {
        onError(t("/{name} acts on a mate: use it in the mate's box, or address one in the workspace bar.", { name: parsed.name }))
        return true
      }
      if (!cmd) {
        onError(t("There's no /{name} command. Type / to see them, or start with \\ to send the line as text.", { name: parsed.name }))
        return true
      }
      let out: CommandResult
      try {
        out = await cmd.run(parsed.args, context())
      } catch (e) {
        onError(String((e as Error).message ?? e))
        return true
      }
      // A refused command keeps the line, so it can be fixed and sent again; so does one whose form isn't here.
      if (!out?.error && formAsked.current) return (onError(formAsked.current), true)
      if (out?.error) return (onError(out.error), true)
      if (text) keepNote.current = true
      setText('')
      setNote(out?.note ?? null)
      return true
    },
  }
}
