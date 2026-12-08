import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Shell } from './bridge.ts'
import { useUpdateBanner, type UpdateBanner } from './updates.ts'

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

describe('useUpdateBanner', () => {
  let host: HTMLElement
  let root: Root

  beforeEach(() => {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  function Harness({ shell }: { shell: Shell }) {
    const { banner, installing, apply } = useUpdateBanner(shell)
    if (!banner) return <span data-state="none" />
    return (
      <button type="button" data-state={banner.state} disabled={installing} onClick={apply}>
        {installing ? 'installing' : banner.version}
      </button>
    )
  }

  test('renders available and ready banners and dispatches install vs restart', async () => {
    let listener: ((b: UpdateBanner | null) => void) | null = null
    let installs = 0
    let restarts = 0
    const shell = {
      updateBanner: async () => ({ state: 'available', version: '0.2.0' }) as UpdateBanner,
      onUpdateBanner: (cb: (b: UpdateBanner | null) => void) => {
        listener = cb
        return () => {
          listener = null
        }
      },
      updateInstall: async () => {
        installs += 1
      },
      updateRestart: async () => {
        restarts += 1
      },
    } as unknown as Shell

    await act(async () => {
      root.render(<Harness shell={shell} />)
    })

    const btn = host.querySelector('button')!
    expect(btn.dataset.state).toBe('available')
    expect(btn.textContent).toBe('0.2.0')

    await act(async () => {
      btn.click()
    })
    expect(installs).toBe(1)
    expect(restarts).toBe(0)

    // A background auto-update finishes and emits ready.
    await act(async () => {
      listener?.({ state: 'ready', version: '0.2.0' })
    })
    // Even if a fresh shell starts directly in ready state, clicking restarts.
    const readyShell = {
      ...shell,
      updateBanner: async () => ({ state: 'ready', version: '0.2.0' }) as UpdateBanner,
    } as unknown as Shell

    await act(async () => {
      root.render(<Harness shell={readyShell} />)
    })
    const readyBtn = host.querySelector('button')!
    expect(readyBtn.dataset.state).toBe('ready')
    await act(async () => {
      readyBtn.click()
    })
    expect(restarts).toBe(1)
  })
})
