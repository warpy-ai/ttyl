// Copied from Rare UI (https://rareui.com, https://github.com/swamimalode07/rare-ui).
// Copyright (c) 2026 Swami Malode. MIT + Commons Clause License Condition v1.0 + Attribution.
// The copyright notice and credit must stay; see app/THIRD_PARTY.md.
// Changed for ttyl: every colour is a theme token, so the block repaints with the theme. Syntax reads in
// the theme's text, accent and signal colours, and diff additions and removals in done and error.


import { Copy } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { Highlight, type PrismTheme } from 'prism-react-renderer'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { cn } from './utils.ts'
import { t } from '../../lib/i18n/index.ts'

const TAP_SPRING = { type: 'spring', stiffness: 500, damping: 30 } as const
const SWAP_SPRING = { type: 'spring', duration: 0.3, bounce: 0 } as const
const CHECK_SPRING = { type: 'spring', duration: 0.4, bounce: 0.35 } as const
const COPY_RESET_MS = 1800

export type CodeBlockProps = Omit<React.ComponentProps<'div'>, 'children'> & {
    /** The source code to render. */
    code: string
    /** Prism language id, e.g. "tsx", "css", "json", "bash". */
    language?: string
    /** Filename or path shown in the header. Falls back to the language id when omitted. */
    filename?: string
    /** Show the outer frame — background, border, rounded corners, and header. Turn off to render just the code. */
    showFrame?: boolean
    /** Show the header bar. Ignored when the frame is off. */
    showHeader?: boolean
    /** Show the line-number gutter. */
    showLineNumbers?: boolean
    /** Show the copy-to-clipboard button. */
    showCopyButton?: boolean
    /** Optional 1-based line numbers to highlight with an accent wash. Off when omitted. */
    highlightLines?: number[]
}

/** ttyl: the frame, in the theme's tokens. */
const colors = {
    // The accent, or the ink where the accent wouldn't read (lib/theme.ts).
    accent: 'var(--link)',
    bg: 'var(--card)',
    border: 'var(--edge)',
    headerBg: 'var(--fill-soft)',
    plain: 'var(--text)',
    muted: 'var(--text-dim)',
    gutter: 'var(--text-dim)',
    hoverWash: 'var(--fill-soft)',
    floatBg: 'var(--fill-soft)',
    selection: 'var(--selection)',
    lineWash: 'var(--accent-soft)',
}

/** A signal or tint leaned toward the text, so it reads on the card in every theme. */
const toward = (token: string, pct: number) => `color-mix(in srgb, var(${token}) ${pct}%, var(--text))`

// ttyl: syntax in the theme's text, accent and signals, mapped as GitHub groups its tokens.
const theme: PrismTheme = {
    plain: { color: colors.plain, backgroundColor: 'transparent' },
    styles: [
        { types: ['comment', 'prolog', 'doctype', 'cdata'], style: { color: 'var(--text-dim)', fontStyle: 'italic' } },
        { types: ['punctuation'], style: { color: 'var(--body)' } },
        { types: ['keyword', 'operator', 'important', 'atrule', 'rule', 'module', 'control-flow'], style: { color: colors.accent } },
        { types: ['string', 'char', 'template-string', 'attr-value', 'url'], style: { color: toward('--done', 75) } },
        { types: ['function', 'function-variable', 'method', 'macro'], style: { color: toward('--working', 75) } },
        { types: ['number', 'boolean', 'constant', 'symbol', 'property', 'attr-name', 'unit', 'hexcode', 'key'], style: { color: toward('--ask', 75) } },
        { types: ['class-name', 'maybe-class-name', 'builtin', 'variable', 'parameter', 'namespace', 'lifetime-annotation'], style: { color: toward('--tint-5', 75) } },
        { types: ['tag', 'selector', 'regex', 'section', 'table'], style: { color: toward('--tint-6', 75) } },
        { types: ['inserted'], style: { color: 'var(--done)' } },
        { types: ['deleted'], style: { color: 'var(--error)' } },
        { types: ['bold'], style: { fontWeight: '600' } },
        { types: ['italic'], style: { fontStyle: 'italic' } },
    ],
}

/* ------------------------------- copy button ------------------------------- */

function CopyButton({ code, floating }: { code: string; floating?: boolean }) {
    const [copied, setCopied] = useState(false)
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

    useEffect(() => () => {
        if (timer.current) clearTimeout(timer.current)
    }, [])

    const copy = useCallback(async () => {
        try {
            if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(code)
            } else {
                // Fallback for non-secure contexts where the Clipboard API is unavailable.
                const area = document.createElement('textarea')
                area.value = code
                area.style.position = 'fixed'
                area.style.opacity = '0'
                document.body.appendChild(area)
                area.select()
                document.execCommand('copy')
                area.remove()
            }
        } catch {
            return
        }
        setCopied(true)
        if (timer.current) clearTimeout(timer.current)
        timer.current = setTimeout(() => setCopied(false), COPY_RESET_MS)
    }, [code])

    const reduceMotion = useReducedMotion()
    const swap = reduceMotion
        ? {
              initial: { opacity: 0 },
              animate: { opacity: 1 },
              exit: { opacity: 0 },
          }
        : {
              initial: { opacity: 0, scale: 0.5, filter: 'blur(4px)' },
              animate: { opacity: 1, scale: 1, filter: 'blur(0px)' },
              exit: { opacity: 0, scale: 0.5, filter: 'blur(4px)' },
          }

    return (
        <motion.button
            type='button'
            data-slot='code-block-copy'
            aria-label={copied ? t('Copied') : t('Copy code')}
            onClick={copy}
            whileTap={reduceMotion ? undefined : { scale: 0.9 }}
            transition={TAP_SPRING}
            className={cn(
                'relative grid size-7 place-items-center rounded-lg text-(--cb-gutter) outline-none transition-[background-color,color] duration-150 ease-out hover:bg-(--cb-hover-wash) hover:text-(--cb-plain) focus-visible:ring-2 focus-visible:ring-(--cb-accent)/60',
                copied &&
                    'bg-(--cb-accent)/12 text-(--cb-accent) hover:bg-(--cb-accent)/12 hover:text-(--cb-accent)',
                floating &&
                    'absolute top-2.5 right-2.5 z-10 border border-(--cb-border) bg-(--cb-float-bg) backdrop-blur-md',
            )}
        >
            <AnimatePresence initial={false}>
                {copied ? (
                    <motion.span
                        key='check'
                        className='col-start-1 row-start-1'
                        {...swap}
                        transition={reduceMotion ? { duration: 0.15 } : CHECK_SPRING}
                    >
                        <svg
                            viewBox='0 0 24 24'
                            fill='none'
                            stroke='currentColor'
                            strokeWidth={2.5}
                            strokeLinecap='round'
                            strokeLinejoin='round'
                            className='size-3.5'
                            aria-hidden
                        >
                            <motion.path
                                d='M4 12.5l5 5L20 6.5'
                                initial={reduceMotion ? false : { pathLength: 0 }}
                                animate={{ pathLength: 1 }}
                                transition={{ duration: 0.2, ease: 'easeOut', delay: 0.05 }}
                            />
                        </svg>
                    </motion.span>
                ) : (
                    <motion.span
                        key='copy'
                        className='col-start-1 row-start-1'
                        {...swap}
                        transition={reduceMotion ? { duration: 0.15 } : SWAP_SPRING}
                    >
                        <Copy className='size-3.5' />
                    </motion.span>
                )}
            </AnimatePresence>
        </motion.button>
    )
}

export function CodeBlock({
    code,
    language = 'tsx',
    filename,
    showFrame = true,
    showHeader = true,
    showLineNumbers = true,
    showCopyButton = true,
    highlightLines,
    className,
    style,
    ...props
}: CodeBlockProps) {
    // don't crash on bad props
    const safeLanguage = typeof language === 'string' ? language : 'tsx'
    const trimmed = useMemo(() => {
        const source = typeof code === 'string' ? code : String(code ?? '')
        return source.replace(/^\n+/, '').trimEnd()
    }, [code])
    const highlighted = useMemo(
        () => new Set(Array.isArray(highlightLines) ? highlightLines : []),
        [highlightLines],
    )

    const cssVars = {
        '--cb-accent': colors.accent,
        '--cb-bg': colors.bg,
        '--cb-border': colors.border,
        '--cb-header-bg': colors.headerBg,
        '--cb-plain': colors.plain,
        '--cb-muted': colors.muted,
        '--cb-gutter': colors.gutter,
        '--cb-hover-wash': colors.hoverWash,
        '--cb-float-bg': colors.floatBg,
        '--cb-selection': colors.selection,
        '--cb-line-wash': colors.lineWash,
    } as React.CSSProperties

    return (
        <div
            data-slot='code-block'
            className={cn(
                'group relative flex flex-col overflow-hidden text-left',
                showFrame && 'rounded-2xl border border-(--cb-border) bg-(--cb-bg)',
                className,
            )}
            style={{ ...cssVars, ...style }}
            {...props}
        >
            {showFrame && showHeader && (
                <div
                    data-slot='code-block-header'
                    className='flex h-10 shrink-0 items-center gap-3 border-b border-(--cb-border) bg-(--cb-header-bg) px-3.5 backdrop-blur-md'
                >
                    <span className='min-w-0 flex-1 truncate font-mono text-xs text-(--cb-muted)'>
                        {filename ?? safeLanguage}
                    </span>
                    {showCopyButton && <CopyButton code={trimmed} />}
                </div>
            )}

            {!(showFrame && showHeader) && showCopyButton && <CopyButton code={trimmed} floating />}

            <div
                data-slot='code-block-viewport'
                role='region'
                aria-label={filename ?? `${safeLanguage} code`}
                tabIndex={0}
                className={cn(
                    'min-h-0 flex-1 overflow-auto outline-none selection:bg-(--cb-selection) focus-visible:ring-2 focus-visible:ring-(--cb-accent)/40 [scrollbar-width:thin] [scrollbar-color:var(--cb-border)_transparent]',
                    showFrame && 'py-3',
                )}
            >
                <Highlight code={trimmed} language={safeLanguage} theme={theme}>
                    {({ tokens, getLineProps, getTokenProps }) => {
                        const gutterWidth = `${String(tokens.length).length}ch`
                        return (
                            <pre
                                data-slot='code-block-pre'
                                className='w-max min-w-full font-mono text-[13px] leading-6 [tab-size:4]'
                            >
                                {tokens.map((line, i) => {
                                    const lineProps = getLineProps({ line })
                                    return (
                                        <div
                                            key={i}
                                            {...lineProps}
                                            className={cn(
                                                'relative flex min-w-full',
                                                showFrame && 'px-3.5',
                                                highlighted.has(i + 1) && 'bg-(--cb-line-wash)',
                                                lineProps.className,
                                            )}
                                        >
                                            {showLineNumbers && (
                                                <span
                                                    aria-hidden
                                                    className='mr-4 shrink-0 text-right text-(--cb-gutter) select-none'
                                                    style={{ width: gutterWidth }}
                                                >
                                                    {i + 1}
                                                </span>
                                            )}
                                            <span className='pr-3.5'>
                                                {line.map((token, key) => (
                                                    <span key={key} {...getTokenProps({ token })} />
                                                ))}
                                            </span>
                                        </div>
                                    )
                                })}
                            </pre>
                        )
                    }}
                </Highlight>
            </div>
        </div>
    )
}

export default CodeBlock
