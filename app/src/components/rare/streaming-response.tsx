// Copied from Rare UI (https://rareui.com, https://github.com/swamimalode07/rare-ui).
// Copyright (c) 2026 Swami Malode. MIT + Commons Clause License Condition v1.0 + Attribution.
// The copyright notice and credit must stay; see app/THIRD_PARTY.md.
// Changed for ttyl: finished code blocks can render through renderCode; "•" bullets are list items; and with
// `refs`, https links, #N references, and paths or identifiers left without backticks become links and code
// (lib/refs.ts). Without `refs`, links stay plain text. The text is GitHub-flavoured markdown parsed by
// lib/markdown.ts (or GitHub's own HTML) and walked into React through an allowlist, in place of the
// original line parser, so tables, task lists, alerts, nested lists and the HTML GitHub allows all render.
// The rating buttons show only with `onFeedback`, as retry does with `onRetry`. Code blocks, task boxes,
// callouts and tables take ttyl's quiet reply look (components/reply.css).


import { Check, ChevronRight, Copy, Image as ImageIcon, RotateCcw, ThumbsDown, ThumbsUp } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion, type Transition, type Variants } from 'motion/react'
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { cn } from './utils.ts'
import { refSegments, trimUrl, urlLabel, type Refs, type RefTarget } from '../../lib/refs.ts'
import {
    alertOf,
    BLOCKISH,
    DROP,
    guessLanguage,
    imageAllowed,
    KEEP,
    numericColumns,
    parseHtml,
    preLanguage,
    prismLanguage,
    safeHref,
    streamBlocks,
    takeAlert,
    toHtml,
    type AlertKind,
} from '../../lib/markdown.ts'
import { modDown } from '../../lib/keys.ts'
import { t } from '../../lib/i18n/index.ts'

export type StreamingResponseStatus = 'streaming' | 'done' | 'stopped'
export type StreamingResponseFeedback = 'up' | 'down' | null

const SPEED = 8
const MAX_CHUNK = 3
// a backlog this many words long doubles the pace, so a burst drains fast but never jumps
const CATCH_UP = 16
const SENTENCE_PAUSE_MS = 240
const CLAUSE_PAUSE_MS = 90
const SHARPEN_MS = 260
const DEVELOP_MS = 520
const GLIDE_MS = 180
const STAGGER_MS = 16
const MAX_STAGGER_MS = 60
// ttyl: past this many words mounting in one frame (a reply landing whole,
// a big catch-up chunk), the rest just show: a few hundred animations at
// once cost more than the frame they're meant to smooth (#408).
const MAX_DEVELOPING = 48
const COPIED_MS = 1600

const POP: Transition = { type: 'spring', duration: 0.4, bounce: 0.45 }
const SWAP: Transition = { type: 'spring', duration: 0.35, bounce: 0.2 }
const INSTANT: Transition = { duration: 0 }

const rowVariants: Variants = {
    hidden: { opacity: 0 },
    show: { opacity: 1, transition: { staggerChildren: 0.05 } },
}

const itemVariants: Variants = {
    hidden: { opacity: 0, y: 4, filter: 'blur(4px)' },
    show: { opacity: 1, y: 0, filter: 'blur(0px)', transition: SWAP },
}

// only whole words show while streaming, so a word never appears half-typed
function wordEnds(text: string, final: boolean) {
    const ends: number[] = []
    for (const match of text.matchAll(/\S+/g)) {
        const end = match.index + match[0].length
        if (end < text.length || final) {
            ends.push(end)
        }
    }
    return ends
}

const fresh = { at: 0, n: 0 }

function Word({ animate, ink, children }: { animate: boolean; ink?: string; children: React.ReactNode }) {
    const ref = useRef<HTMLSpanElement>(null)

    useLayoutEffect(() => {
        const el = ref.current
        if (!el || !animate) {
            return
        }
        // words that mount in the same frame stagger in reading order
        const now = performance.now()
        if (now - fresh.at > 8) {
            fresh.at = now
            fresh.n = 0
        }
        if (fresh.n >= MAX_DEVELOPING) {
            return
        }
        const delay = Math.min(fresh.n * STAGGER_MS, MAX_STAGGER_MS)
        fresh.n += 1
        el.animate([{ filter: 'blur(5px)' }, { filter: 'blur(0px)' }], {
            duration: SHARPEN_MS,
            delay,
            easing: 'cubic-bezier(0.2, 0.7, 0.3, 1)',
            fill: 'backwards',
        })
        el.animate([{ opacity: 0 }, { opacity: 1 }], {
            duration: DEVELOP_MS,
            delay,
            easing: 'cubic-bezier(0.25, 0.6, 0.35, 1)',
            fill: 'backwards',
        })
        if (ink) {
            // ttyl: a lone 0% keyframe eases to the word's own colour, with no
            // getComputedStyle per word forcing a style recalc mid-stream (#408)
            el.animate([{ color: ink, offset: 0 }], { duration: DEVELOP_MS, delay, easing: 'ease-out', fill: 'backwards' })
        }
    }, [animate, ink])

    return <span ref={ref}>{children}</span>
}

type Ctx = {
    i: number
    from: number
    ink?: string
    caret: React.ReactNode
    renderCode?: RenderCode
    refs?: Refs
    /** Look for links and #N in plain text (GitHub's HTML has them already). */
    scan?: boolean
    /** Show paths and identifiers left without backticks as code. */
    autoCode?: boolean
}

/** ttyl: renders a finished fenced code block: its fence's language, its text, and the file the fence names. */
export type RenderCode = (lang: string, text: string, file: string | null) => React.ReactNode

const CODE = 'md-code'

// ttyl: a reference the box resolved, as a link that says where it goes; a #N reads as a chip.
function RefLink({ target, chip, children }: { target: RefTarget; chip?: boolean; children: React.ReactNode }) {
    return (
        <a
            href={target.href ?? '#'}
            className={chip ? 'ref-link ref-chip' : 'ref-link'}
            title={target.title}
            onClick={(e) => {
                e.preventDefault()
                target.open({ meta: modDown(e) })
            }}
        >
            {children}
        </a>
    )
}

function words(text: string, ctx: Ctx, key: string): React.ReactNode[] {
    return text.split(/(\s+)/).map((token, t) => {
        if (!token) {
            return null
        }
        if (/^\s+$/.test(token)) {
            return token.includes('\n') ? <br key={`b${key}-${t}`} /> : token
        }
        return word(ctx, token)
    })
}

// ttyl: only a word that develops in gets a span of its own. Settled text,
// like a box's history, is plain text: a span and an effect per word cost
// more than the markdown when a panel of long replies opens.
function word(ctx: Ctx, node: React.ReactNode): React.ReactNode {
    ctx.i += 1
    if (ctx.i <= ctx.from) {
        return typeof node === 'string' ? node : <React.Fragment key={`w${ctx.i}`}>{node}</React.Fragment>
    }
    return (
        <Word key={`w${ctx.i}`} animate ink={ctx.ink}>
            {node}
        </Word>
    )
}

// ttyl: a name in backticks that the surface can open (refs.code) is a link;
// every other one is plain code, which is what a box always gets.
function CodeRef({ ctx, text, published = true, linked = true }: { ctx: Ctx; text: string; published?: boolean; linked?: boolean }) {
    // ttyl: never inside a link. A nested anchor would open both targets on
    // one click, and text nodes already skip refs there (renderNode).
    const target = linked ? ctx.refs?.code?.(text, published) ?? null : null
    const code = <code className={CODE}>{text}</code>
    return target ? <RefLink target={target}>{code}</RefLink> : code
}

// ttyl: prose with its references picked out (lib/refs.ts).
function refText(text: string, ctx: Ctx, key: number): React.ReactNode[] {
    const refs = ctx.refs!
    return (refs.segments ?? refSegments)(text).flatMap((seg, n): React.ReactNode[] => {
        if (seg.t === 'text') {
            return words(seg.s, ctx, `${key}-${n}`)
        }
        if (seg.t === 'code') {
            if (ctx.autoCode === false) return words(seg.s, ctx, `${key}-${n}`)
            return [word(ctx, <CodeRef ctx={ctx} text={seg.s} published={seg.published === true} />)]
        }
        const target = seg.t === 'url' ? refs.url(seg.url) : refs.hash(seg.n, seg.repo)
        const label = seg.t === 'url' ? urlLabel(seg.url) : seg.s
        return [word(ctx, target ? <RefLink target={target} chip={seg.t === 'hash'}>{label}</RefLink> : label)]
    })
}

// ttyl: the reply as GitHub renders markdown. lib/markdown.ts turns the text
// (or takes GitHub's own HTML) into a parsed tree; this walks it into React
// through an allowlist, so no HTML is ever set raw, and every word still
// develops in on its own.

const CARET = 'ttyl-caret'
/** A callout's title, read at render so it follows the app's language. */
const alertTitle = (kind: AlertKind): string =>
  ({ note: t('Note'), tip: t('Tip'), important: t('Important'), warning: t('Heads up'), caution: t('Careful') })[kind]
// ttyl: callouts wear the task list's status tiles
const ALERT_GLYPH: Record<AlertKind, string> = { note: 'i', tip: '\u2713', important: '!', warning: '!', caution: '\u00d7' }

/** The tree to render, with a caret marker after its last word while streaming. */
function buildTree(text: string, html: string | undefined, streaming: boolean, caret: boolean, defs = ''): HTMLElement {
    const root = parseHtml(html ?? toHtml(text, streaming, defs))
    if (caret) {
        const doc = root.ownerDocument
        const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
        let last: Node | null = null
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            if (n.textContent?.trim()) {
                last = n
            }
        }
        const mark = doc.createElement(CARET)
        if (!last) {
            root.appendChild(mark)
        } else {
            // inline code renders as one piece, so the caret goes after it
            let at: Node = last
            while (at.parentElement && at.parentElement.tagName === 'CODE' && at.parentElement.parentElement?.tagName !== 'PRE') {
                at = at.parentElement
            }
            at.parentNode!.insertBefore(mark, at.nextSibling)
        }
    }
    return root
}

type Walk = { ctx: Ctx; final: boolean; inLink: boolean }

function renderChildren(el: Node, w: Walk): React.ReactNode[] {
    const out: React.ReactNode[] = []
    el.childNodes.forEach((child, n) => {
        const node = renderNode(child, w, n)
        if (Array.isArray(node)) {
            out.push(...node)
        } else if (node !== null && node !== undefined) {
            out.push(node)
        }
    })
    return out
}

function renderNode(node: Node, w: Walk, n: number): React.ReactNode {
    if (node.nodeType === 3) {
        const text = node.textContent ?? ''
        if (!text.trim()) {
            const parent = node.parentElement?.tagName.toLowerCase() ?? 'body'
            return BLOCKISH.has(parent) || !text ? null : ' '
        }
        // the HTML already broke the lines it means to; a newline in text is a space
        const flat = text.replace(/\s*\n\s*/g, ' ')
        return w.ctx.refs && !w.inLink && w.ctx.scan ? refText(flat, w.ctx, n) : words(flat, w.ctx, `${w.ctx.i}-${n}`)
    }
    if (node.nodeType !== 1) {
        return null
    }
    return renderElement(node as Element, w, `${(node as Element).tagName}${n}`)
}

function alignOf(el: Element): React.CSSProperties | undefined {
    const align = el.getAttribute('align') ?? (el.getAttribute('style') ?? '').match(/text-align:\s*(left|right|center)/)?.[1]
    return align && /^(left|right|center|justify)$/.test(align) ? { textAlign: align as React.CSSProperties['textAlign'] } : undefined
}

function num(el: Element, name: string): number | undefined {
    const v = Number.parseInt(el.getAttribute(name) ?? '', 10)
    return Number.isFinite(v) && v > 0 ? v : undefined
}

function isTask(li: Element): boolean {
    const first = li.firstElementChild
    const box = first?.tagName === 'P' ? first.firstElementChild : first
    return box?.tagName === 'INPUT' && box.getAttribute('type') === 'checkbox'
}

function Alert({ kind, children }: { kind: AlertKind; children: React.ReactNode }) {
    return (
        <div className={`md-alert md-alert-${kind}`}>
            <span className="task-tile md-alert-tile" aria-hidden="true">
                <b>{ALERT_GLYPH[kind]}</b>
            </span>
            <div className="md-alert-body">
                <b className="md-alert-title">{alertTitle(kind)}.</b>
                {children}
            </div>
        </div>
    )
}

// ttyl: a table's figure columns read right-aligned. Marks the cells on the
// tree, the same each time it's walked.
function markFigures(table: Element) {
    const rows = Array.from(table.querySelectorAll('tr'))
    const body = rows.filter((tr) => tr.parentElement?.tagName !== 'THEAD' && !Array.from(tr.children).every((c) => c.tagName === 'TH'))
    const cols = numericColumns(body.map((tr) => Array.from(tr.children, (c) => c.textContent ?? '')))
    for (const tr of rows) {
        Array.from(tr.children).forEach((cell, i) => cell.toggleAttribute('data-num', cols.has(i)))
    }
}

// ttyl: a diff's added and removed lines, which tint whole.
function diffSide(line: string, diff: boolean): 'add' | 'del' | null {
    if (!diff || /^(\+\+\+|---)(\s|$)/.test(line)) {
        return null
    }
    return line[0] === '+' ? 'add' : line[0] === '-' ? 'del' : null
}

/** ttyl: one line of a code block. A diff's sign sits apart, so its line can tint. */
export function codeLine(line: string, diff: boolean, key: React.Key, body: (text: React.ReactNode) => React.ReactNode = (x) => x) {
    const side = diffSide(line, diff)
    return (
        <div key={key} className={side ? `md-cb-line ${side}` : 'md-cb-line'}>
            {body(
                side ? (
                    <>
                        <i>{line[0]}</i>
                        {line.slice(1)}
                    </>
                ) : (
                    line
                ),
            )}
        </div>
    )
}

/** ttyl: what a code block's header calls its language: the fence's word, or a guess. */
export function codeLabel(lang: string, text: string): string {
    if (lang) {
        return lang.toLowerCase()
    }
    const guess = guessLanguage(text)
    return guess === 'text' ? '' : guess
}

/** ttyl: whether a block's lines read as a diff. */
export function isDiff(lang: string, text: string): boolean {
    return (lang ? prismLanguage(lang) : guessLanguage(text)) === 'diff'
}

// ttyl: GitHub's images, or what they show when they can't load here.
function MdImage({ src, alt, width, height, refs }: { src: string; alt: string; width?: number; height?: number; refs?: Refs }) {
    const [failed, setFailed] = useState(false)
    if (failed || !imageAllowed(src)) {
        const target = safeHref(src) && refs ? refs.url(src) : null
        const label = (
            <span className="md-img-alt">
                <ImageIcon className="size-[1em]" />
                {alt || 'image'}
            </span>
        )
        return target ? <RefLink target={target}>{label}</RefLink> : label
    }
    return <img className="md-img" src={src} alt={alt} width={width} height={height} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
}

function renderPre(el: Element, w: Walk, key: string): React.ReactNode {
    const { ctx } = w
    const text = (el.textContent ?? '').replace(/\n$/, '')
    const lang = preLanguage(el)
    const file = el.getAttribute('data-file')
    const caret = !!el.querySelector(CARET)
    // a finished block hands off to the app's own code block
    if (w.final && !caret && ctx.renderCode) {
        // count its lines as words, so the words after it keep their keys
        ctx.i += text.split('\n').length
        return <React.Fragment key={key}>{ctx.renderCode(lang, text, file)}</React.Fragment>
    }
    // each line fades in as a unit, since code reads by line rather than by word
    const diff = isDiff(lang, text)
    const all = text.split('\n')
    const lines = all.map((line, n) => {
        ctx.i += 1
        const tail = caret && n === all.length - 1 ? ctx.caret : null
        return codeLine(line, diff, `l${ctx.i}`, (body) =>
            ctx.i > ctx.from ? (
                <>
                    <Word animate ink={ctx.ink}>
                        {body}
                    </Word>
                    {tail}
                </>
            ) : (
                <>
                    {body}
                    {tail}
                </>
            ),
        )
    })
    return (
        <CodeFrame key={key} lang={codeLabel(lang, text)} file={file} text={text}>
            {lines}
        </CodeFrame>
    )
}

function renderElement(el: Element, w: Walk, key: string): React.ReactNode {
    const { ctx } = w
    const tag = el.tagName.toLowerCase()
    const cls = el.getAttribute('class') ?? ''
    if (tag === CARET) {
        return <React.Fragment key={key}>{ctx.caret}</React.Fragment>
    }
    // GitHub's chrome around headings and code blocks
    if (DROP.has(tag) || (tag === 'a' && /(^|\s)anchor(\s|$)/.test(cls)) || /zeroclipboard-container|markdown-alert-title/.test(cls)) {
        return null
    }
    const kids = () => renderChildren(el, w)
    if (tag === 'pre') {
        return renderPre(el, w, key)
    }
    const alert = tag === 'div' ? alertOf(el) : tag === 'blockquote' ? takeAlert(el) : null
    if (alert) {
        return (
            <Alert key={key} kind={alert}>
                {kids()}
            </Alert>
        )
    }
    // GitHub's wrappers around headings, code and tables add nothing here
    if (!KEEP.has(tag) || (tag === 'div' && /markdown-heading|highlight|snippet-clipboard-content/.test(cls))) {
        return <React.Fragment key={key}>{kids()}</React.Fragment>
    }
    switch (tag) {
        case 'code':
            return <React.Fragment key={key}>{word(ctx, <CodeRef ctx={ctx} text={el.textContent ?? ''} linked={!w.inLink} />)}</React.Fragment>
        case 'a': {
            const raw = el.getAttribute('href') ?? ''
            const children = renderChildren(el, { ...w, inLink: true })
            const text = el.textContent ?? ''
            // ttyl: marked's autolinker keeps a closing quote or a full stop
            // that ended the sentence rather than the URL, and percent-encodes
            // it into the href. Where the text it came from ends past the URL
            // (lib/refs.ts trimUrl) the link is the URL alone and the
            // punctuation stays the words it belongs to, so the reply still
            // reads and copies as it was written.
            const cut = el.children.length === 0 ? trimUrl(text) : text
            const tail = cut !== text && raw.startsWith(cut) ? text.slice(cut.length) : ''
            const bare = el.children.length === 0 && (text === raw || !!tail)
            const href = tail ? cut : raw
            const target = safeHref(href) && ctx.refs ? ctx.refs.url(href) : null
            // a bare URL reads short: github.com/o/r/pull/12 as o/r#12, unless
            // the surface asked for it whole.
            const label = bare ? [word(ctx, target?.label ?? urlLabel(href))] : children
            const link = target ? (
                <RefLink key={key} target={target}>
                    {label}
                </RefLink>
            ) : (
                <span key={key} className={safeHref(href) ? 'md-link' : undefined}>
                    {label}
                </span>
            )
            if (!tail) return link
            return (
                <React.Fragment key={key}>
                    {link}
                    {word(ctx, tail)}
                </React.Fragment>
            )
        }
        case 'img':
            return (
                <React.Fragment key={key}>
                    {word(
                        ctx,
                        <MdImage
                            src={el.getAttribute('src') ?? ''}
                            alt={el.getAttribute('alt') ?? ''}
                            width={num(el, 'width')}
                            height={num(el, 'height')}
                            refs={ctx.refs}
                        />,
                    )}
                </React.Fragment>
            )
        case 'input': {
            // a status tile rather than a disabled input, which the webview greys out
            if (el.getAttribute('type') !== 'checkbox') {
                return null
            }
            const done = el.hasAttribute('checked')
            return (
                <span key={key} role="checkbox" aria-checked={done} aria-readonly className="task-tile md-task-box" data-state={done ? 'done' : 'open'}>
                    {done && (
                        <svg viewBox="0 0 24 24">
                            <path d="M5 12.5l4.5 4.5L19 7.5" />
                        </svg>
                    )}
                </span>
            )
        }
        case 'br':
            return <br key={key} />
        case 'hr':
            return <hr key={key} />
        case 'table':
            markFigures(el)
            return (
                <div key={key} className="md-table">
                    <table>{kids()}</table>
                </div>
            )
        case 'td':
        case 'th':
            return React.createElement(
                tag,
                { key, className: el.hasAttribute('data-num') ? 'num' : undefined, style: alignOf(el), colSpan: num(el, 'colspan'), rowSpan: num(el, 'rowspan') },
                kids(),
            )
        case 'ul':
        case 'ol': {
            const tasks = Array.from(el.children).some((li) => li.tagName === 'LI' && isTask(li))
            const start = tag === 'ol' ? num(el, 'start') : undefined
            // the numbers are drawn, so they count from where the list starts
            const style = start && start !== 1 ? { counterReset: `md-n ${start - 1}` } : undefined
            return React.createElement(tag, { key, start, style, className: tasks ? 'md-tasks' : undefined }, kids())
        }
        case 'li':
            return (
                <li key={key} className={isTask(el) ? 'md-task' : undefined}>
                    {kids()}
                </li>
            )
        case 'summary':
            return (
                <summary key={key}>
                    <ChevronRight className="md-fold-chev" aria-hidden />
                    {kids()}
                </summary>
            )
        case 'details':
            return (
                <details key={key} open={el.hasAttribute('open')}>
                    {kids()}
                </details>
            )
        case 'abbr':
        case 'time':
            return React.createElement(tag, { key, title: el.getAttribute('title') ?? undefined }, kids())
        case 'p':
        case 'div':
        case 'h1':
        case 'h2':
        case 'h3':
        case 'h4':
        case 'h5':
        case 'h6':
            return React.createElement(tag, { key, style: alignOf(el) }, kids())
        default:
            return React.createElement(tag, { key }, kids())
    }
}

/** The whole reply as React, top-level blocks in order. */
function renderTree(root: HTMLElement, ctx: Ctx, final: boolean, run: number): React.ReactNode[] {
    const w: Walk = { ctx, final, inLink: false }
    const out: React.ReactNode[] = []
    root.childNodes.forEach((child, n) => {
        const node = renderNode(child, w, n)
        if (node !== null && node !== undefined && node !== ' ') {
            out.push(<React.Fragment key={`b${run}-${n}`}>{node}</React.Fragment>)
        }
    })
    return out
}

type BlockProps = {
    text: string
    /** The reply's link definitions, which any piece may use. */
    defs: string
    /** The last piece, still growing: what's open in it closes at its end. */
    open: boolean
    final: boolean
    caret: React.ReactNode
    /** On screen when the reply mounted, so the words there now don't develop in. */
    history: boolean
    reduced: boolean
    ink?: string
    renderCode?: RenderCode
    refs?: Refs
    autoCode: boolean
}

// ttyl: one piece of the reply (lib/markdown.ts streamBlocks). A finished
// piece doesn't change, so it parses and walks once; only the last one
// does again as the reply grows, and a long reply costs a frame what a
// short one does.
const Block = React.memo(
    function Block({ text, defs, open, final, caret, history, reduced, ink, renderCode, refs, autoCode }: BlockProps) {
        // how many words it had when it mounted, if they were history
        const base = useRef<number | null>(null)
        const withCaret = !!caret
        const tree = useMemo(() => buildTree(text, undefined, open, withCaret, defs), [text, defs, open, withCaret])
        const from = reduced ? Infinity : (base.current ?? (history ? Infinity : 0))
        const ctx: Ctx = { i: 0, from, ink, caret, renderCode, refs, scan: true, autoCode }
        const content = renderTree(tree, ctx, final, 0)
        base.current ??= history ? ctx.i : 0
        return <>{content}</>
    },
    // `history` only counts on mount; the caret, only whether there is one
    (a, b) =>
        a.text === b.text &&
        a.defs === b.defs &&
        a.open === b.open &&
        a.final === b.final &&
        !!a.caret === !!b.caret &&
        a.reduced === b.reduced &&
        a.ink === b.ink &&
        a.renderCode === b.renderCode &&
        a.refs === b.refs &&
        a.autoCode === b.autoCode,
)

type CaretTrack = { x: number; y: number; glide?: Animation } | null

function Caret({ ink, reduced, trackRef }: { ink?: string; reduced: boolean; trackRef: React.RefObject<CaretTrack> }) {
    const ref = useRef<HTMLSpanElement>(null)

    // the dot slides to each new word, starting from wherever it visibly is so a slide cut short never snaps back
    useLayoutEffect(() => {
        const el = ref.current
        if (!el) {
            return
        }
        const last = trackRef.current
        const offset = (last?.glide?.effect as KeyframeEffect | null | undefined)?.target === el ? Number.parseFloat(getComputedStyle(el).translate) || 0 : 0
        const rect = el.getBoundingClientRect()
        const x = rect.left - offset
        if (last && last.x === x && last.y === rect.top) {
            return
        }
        last?.glide?.cancel()
        const from = last ? last.x + offset - x : 0
        const sameLine = last && Math.abs(last.y - rect.top) <= 2
        trackRef.current = {
            x,
            y: rect.top,
            glide:
                sameLine && from < 0 && !reduced
                    ? el.animate([{ translate: `${from}px 0` }, { translate: '0 0' }], {
                          duration: GLIDE_MS,
                          easing: 'cubic-bezier(0.25, 0.8, 0.3, 1)',
                      })
                    : undefined,
        }
    })

    return (
        <span
            ref={ref}
            aria-hidden
            data-slot="streaming-response-caret"
            className="ml-1.5 inline-block size-[0.4em] rounded-full bg-current align-[0.05em] opacity-60 motion-safe:animate-pulse"
            style={ink ? { backgroundColor: ink } : undefined}
        />
    )
}

/** ttyl: a code block's well: the language and file over the lines, copy on the right. A block that's still
 * arriving and the highlighted one it becomes share it, so nothing moves when it lands. */
export function CodeFrame({ lang, file, text, children }: { lang: string; file?: string | null; text: string; children: React.ReactNode }) {
    const [copied, setCopied] = useState(false)
    const timer = useRef<number | undefined>(undefined)
    useEffect(() => () => window.clearTimeout(timer.current), [])

    const copy = () => {
        navigator.clipboard?.writeText(text).catch(() => {})
        setCopied(true)
        window.clearTimeout(timer.current)
        timer.current = window.setTimeout(() => setCopied(false), COPIED_MS)
    }

    return (
        <div className="md-cb">
            <div className="md-cb-head">
                {lang && <span className="md-cb-lang">{lang}</span>}
                {file && <span className="md-cb-file">{file}</span>}
                <IconButton label={copied ? t('Copied') : t('Copy code')} onClick={copy} className="md-cb-copy">
                    <SwapIcon on={copied} off={<Copy className="size-3.5" />} onIcon={<Check className="size-3.5" />} />
                </IconButton>
            </div>
            <pre>
                <code>{children}</code>
            </pre>
        </div>
    )
}

function IconButton({
    label,
    pressed,
    className,
    ...props
}: React.ComponentProps<'button'> & { label: string; pressed?: boolean }) {
    return (
        <button
            type="button"
            aria-label={label}
            title={label}
            aria-pressed={pressed}
            className={cn(
                'relative flex size-8 cursor-pointer items-center justify-center rounded-full outline-none transition-colors hover:bg-(--fill-soft) hover:text-(--text) focus-visible:ring-2 focus-visible:ring-(--edge-strong)',
                className,
            )}
            {...props}
        />
    )
}

function SwapIcon({ on, off, onIcon }: { on: boolean; off: React.ReactNode; onIcon: React.ReactNode }) {
    const reduced = useReducedMotion()
    return (
        <span className="grid">
            <AnimatePresence initial={false}>
                <motion.span
                    key={on ? 'on' : 'off'}
                    className="col-start-1 row-start-1 grid place-items-center"
                    initial={{ scale: 0.5, opacity: 0, filter: 'blur(3px)' }}
                    animate={{ scale: 1, opacity: 1, filter: 'blur(0px)' }}
                    exit={{ scale: 0.5, opacity: 0, filter: 'blur(3px)' }}
                    transition={reduced ? INSTANT : SWAP}
                >
                    {on ? onIcon : off}
                </motion.span>
            </AnimatePresence>
        </span>
    )
}

export type StreamingResponseProps = Omit<React.ComponentProps<'div'>, 'children'> & {
    text: string
    status?: StreamingResponseStatus
    speed?: number
    ink?: string
    actions?: boolean
    defaultFeedback?: StreamingResponseFeedback
    /** A promise that rejects puts the thumbs back as they were. */
    onFeedback?: (feedback: StreamingResponseFeedback) => void | Promise<unknown>
    onRetry?: () => void
    onCopy?: (text: string) => void
    /** ttyl: renders a finished fenced code block. */
    renderCode?: RenderCode
    /** ttyl: resolves links and #N references; without it they stay text. */
    refs?: Refs
    /** ttyl: GitHub's own rendering of `text` (`body_html`), shown instead of parsing it. */
    html?: string
    /** ttyl: paths and identifiers without backticks show as code (on by default; GitHub doesn't). */
    autoCode?: boolean
}

function StreamingResponse({
    text,
    status = 'done',
    speed = SPEED,
    ink,
    actions = true,
    defaultFeedback = null,
    onFeedback,
    onRetry,
    onCopy,
    renderCode,
    refs,
    html,
    autoCode = true,
    className,
    ...props
}: StreamingResponseProps) {
    const reduced = !!useReducedMotion()
    const streaming = status === 'streaming'

    // text that is already there on mount, like history, shows at once without animating
    const [initial] = useState(() => (status === 'streaming' ? 0 : text.length))
    const [shown, setShown] = useState(initial)
    // Words on screen at the first render are history and show at once.
    const mounted = useRef(false)
    // How many pieces were finished then (streamBlocks).
    const settledAtMount = useRef<number | null>(null)
    const count = useRef(wordEnds(text.slice(0, initial), true).length)
    const wait = useRef(0)
    const [run, setRun] = useState(0)
    const seen = useRef(text.slice(0, initial))

    useEffect(() => {
        if (status === 'stopped') {
            return
        }
        const ends = wordEnds(text, !streaming)
        let frame = 0
        let last = performance.now()
        const tick = (now: number) => {
            wait.current -= Math.min(now - last, 100)
            last = now
            // anything but an append, like a regenerated answer, starts over
            if (!text.startsWith(seen.current)) {
                count.current = 0
                wait.current = 0
                setRun((n) => n + 1)
            }
            if (reduced) {
                count.current = ends.length
            }
            // words land in uneven chunks after uneven gaps, like tokens off a real model
            while (wait.current <= 0 && count.current < ends.length) {
                const backlog = ends.length - count.current
                const chunk = 1 + Math.floor(Math.random() * MAX_CHUNK) + Math.floor(backlog / CATCH_UP)
                count.current = Math.min(ends.length, count.current + chunk)
                const tail = text[ends[count.current - 1] - 1]
                const pause = /[.!?]/.test(tail) ? SENTENCE_PAUSE_MS : /[,;:]/.test(tail) ? CLAUSE_PAUSE_MS : 0
                const gap = ((chunk * 1000) / Math.max(speed, 1)) * (0.5 + Math.random())
                wait.current += (gap + pause) / (1 + backlog / CATCH_UP)
            }
            // a finished answer ending in whitespace still counts as fully shown
            const end = !streaming && count.current >= ends.length ? text.length : (ends[count.current - 1] ?? 0)
            seen.current = text.slice(0, end)
            setShown(end)
            if (count.current < ends.length) {
                frame = requestAnimationFrame(tick)
            }
        }
        frame = requestAnimationFrame(tick)
        return () => cancelAnimationFrame(frame)
    }, [text, status, streaming, speed, reduced])

    const visible = text.slice(0, shown)
    const settled = status === 'stopped' || (!streaming && shown >= text.length)
    const caretTrack = useRef<CaretTrack>(null)
    const caret = !settled ? <Caret key="caret" ink={ink} reduced={reduced} trackRef={caretTrack} /> : null

    // GitHub's HTML is only ever history, so it shows whole
    // Parsing is the dear part (markdown, then DOMParser): do it again only
    // when what it reads changes, not on every render of the box around it.
    const tree = useMemo(() => (html ? buildTree(text, html, false, false) : null), [text, html])
    // Markdown goes piece by piece, so only the last piece parses again as it grows.
    const split = useMemo(() => (html ? null : streamBlocks(visible)), [html, visible])
    let content: React.ReactNode[]
    if (tree) {
        const ctx: Ctx = { i: 0, from: reduced || !run ? Infinity : 0, ink, caret, renderCode, refs, scan: false, autoCode }
        content = renderTree(tree, ctx, !streaming, run)
    } else {
        const history = !mounted.current
        const { pieces, defs } = split!
        // The pieces finished at the first render never change, so they
        // render as one: history parses about as dear as it did whole.
        settledAtMount.current ??= history ? pieces.length - 1 : 0
        const joined = run ? 0 : Math.min(settledAtMount.current, pieces.length - 1)
        const parts = joined > 0 ? [pieces.slice(0, joined).join(''), ...pieces.slice(joined)] : pieces
        content = parts.map((piece, n) => {
            const last = n === parts.length - 1
            return (
                <Block
                    key={joined > 0 && n === 0 ? `h${run}` : `p${run}-${n + (joined > 0 ? joined - 1 : 0)}`}
                    text={piece}
                    defs={defs}
                    open={last && !settled}
                    final={!streaming}
                    caret={last ? caret : null}
                    history={history}
                    reduced={reduced}
                    ink={ink}
                    renderCode={renderCode}
                    refs={refs}
                    autoCode={autoCode}
                />
            )
        })
    }
    useEffect(() => {
        mounted.current = true
    }, [])

    const [feedback, setFeedback] = useState<StreamingResponseFeedback>(defaultFeedback)
    useEffect(() => setFeedback(defaultFeedback), [defaultFeedback])
    const [copied, setCopied] = useState(false)
    const [spins, setSpins] = useState(0)
    const copyTimer = useRef<number | undefined>(undefined)
    useEffect(() => () => window.clearTimeout(copyTimer.current), [])

    const copy = () => {
        // after a stop, copy what the reader actually saw
        const value = status === 'stopped' ? visible : text
        navigator.clipboard?.writeText(value).catch(() => {})
        onCopy?.(value)
        setCopied(true)
        window.clearTimeout(copyTimer.current)
        copyTimer.current = window.setTimeout(() => setCopied(false), COPIED_MS)
    }

    const vote = (value: 'up' | 'down') => {
        const next = feedback === value ? null : value
        const was = feedback
        setFeedback(next)
        Promise.resolve(onFeedback?.(next)).catch(() => setFeedback(was))
    }

    return (
        <div
            data-slot="streaming-response"
            data-status={status}
            aria-busy={!settled}
            className={cn('flex flex-col text-[15px] leading-7', className)}
            {...props}
        >
            <div className="flex flex-col gap-4 break-words">{content.length ? content : caret && <p>{caret}</p>}</div>

            <AnimatePresence>
                {actions && settled && (
                    <motion.div
                        key="actions"
                        data-slot="streaming-response-actions"
                        variants={rowVariants}
                        initial={reduced ? false : 'hidden'}
                        animate="show"
                        exit="hidden"
                        className="-ml-2 mt-2 flex items-center text-(--text-dim)"
                    >
                        <motion.span variants={itemVariants}>
                            <IconButton label={copied ? t('Copied') : t('Copy')} onClick={copy}>
                                <SwapIcon on={copied} off={<Copy className="size-4" />} onIcon={<Check className="size-4" />} />
                            </IconButton>
                        </motion.span>
                        {onFeedback && (['up', 'down'] as const).map((value) => {
                            const active = feedback === value
                            const Icon = value === 'up' ? ThumbsUp : ThumbsDown
                            return (
                                <motion.span key={value} variants={itemVariants}>
                                    <IconButton
                                        label={value === 'up' ? t('Good response') : t('Bad response')}
                                        pressed={active}
                                        onClick={() => vote(value)}
                                        className={active ? 'text-(--text)' : undefined}
                                        style={active && ink ? { color: ink } : undefined}
                                    >
                                        <motion.span
                                            key={String(active)}
                                            className="grid place-items-center"
                                            initial={active && !reduced ? { scale: 0.6, rotate: value === 'up' ? -14 : 14 } : false}
                                            animate={{ scale: 1, rotate: 0 }}
                                            transition={POP}
                                        >
                                            <Icon className="size-4" fill={active ? 'currentColor' : 'none'} fillOpacity={0.2} />
                                        </motion.span>
                                    </IconButton>
                                </motion.span>
                            )
                        })}
                        {onRetry && (
                            <motion.span variants={itemVariants}>
                                <IconButton
                                    label={t('Retry')}
                                    onClick={() => {
                                        setSpins((n) => n + 1)
                                        onRetry()
                                    }}
                                >
                                    <motion.span
                                        key={spins}
                                        className="grid place-items-center"
                                        initial={spins && !reduced ? { rotate: 0 } : false}
                                        animate={{ rotate: -360 }}
                                        transition={{ type: 'spring', duration: 0.7, bounce: 0.2 }}
                                    >
                                        <RotateCcw className="size-4" />
                                    </motion.span>
                                </IconButton>
                            </motion.span>
                        )}
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    )
}

export { StreamingResponse }
export default StreamingResponse
