// For tests: every test file runs in one bun process with the others, so
// what a test leaves behind (a mounted panel, a switched key platform) is
// there for the files after it. A test that fails before its own unmount
// would otherwise leave its panel listening to the stores the next file's
// panels use. `isolate()` puts both back after every test, pass or fail.

import { afterAll, afterEach, beforeEach } from 'bun:test'
import { act } from 'react'
import { createRoot as reactRoot, type Root, type RootOptions } from 'react-dom/client'
import { platformOf, setPlatformForTests } from './keys.ts'
import { forgetPanelVoice } from './panelVoice.ts'

/** The roots a test mounted and hasn't unmounted, with the element each one drew into. */
const live = new Map<Root, Element | DocumentFragment>()

/** React's createRoot, remembered until it unmounts so `isolate()` can unmount it if the test didn't. */
export function createRoot(el: Element | DocumentFragment, options?: RootOptions): Root {
  const root = reactRoot(el, options)
  live.set(root, el)
  const unmount = root.unmount.bind(root)
  root.unmount = () => (live.delete(root), unmount())
  return root
}

/** Unmounts what is still mounted, drops its element, and gives the keys the platform this file's navigator reports. */
export async function cleanup() {
  const left = [...live]
  live.clear()
  if (left.length) await act(async () => left.forEach(([root]) => root.unmount()))
  for (const [, el] of left) if (el instanceof Element) el.remove()
  setPlatformForTests(platformOf(globalThis.navigator))
}

/**
 * Call once at the top of a test file. Each test starts on the platform the
 * file's navigator reports, and after it every root it mounted through
 * `createRoot` here is unmounted. A root made in a `beforeAll` and kept
 * across tests should come from react-dom itself, not from here. When the
 * file ends, the window's one mic store (lib/panelVoice.ts) is put back to
 * no mic, so a mode a file's window set isn't the next file's.
 */
export function isolate() {
  beforeEach(() => setPlatformForTests(platformOf(globalThis.navigator)))
  afterEach(cleanup)
  afterAll(forgetPanelVoice)
}
