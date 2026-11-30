import { describe, expect, test } from 'bun:test'
import type { Shell } from './bridge.ts'
import { createStage } from './stage.ts'
import type { ArtifactRef, MateView } from './types.ts'

const mate = (id: string, workspace: number, parent?: string) => ({ id, workspace, parent }) as MateView
const shell = { windowShows() {} } as unknown as Shell
const plan: ArtifactRef = { id: 'a1', title: 'Plan', kind: 'doc', version: 3 }

describe("Manage's Artifacts opens one beside its mate's chat", () => {
  test('a box that is not listening yet gets it once it does, in its workspace, with the sheet gone', async () => {
    const stage = createStage(shell, () => [mate('m1', 2)], { kind: 'settings', tab: 'artifacts', workspace: 1 })
    await stage.bridge.openArtifact('m1', plan)
    expect(stage.get()).toMatchObject({ sheet: null, workspace: 2, focused: 'm1' })
    expect(stage.get().open.has('m1')).toBe(true)

    const got: ArtifactRef[] = []
    stage.bridge.onOpenArtifact('m1', (a) => got.push(a))
    stage.bridge.onOpenArtifact('m1', (a) => got.push(a))
    expect(got).toEqual([plan])
  })

  test("a listening box gets it at once; a helper's opens in its parent's box", async () => {
    const stage = createStage(shell, () => [mate('m1', 1), mate('h1', 1, 'm1')])
    const got: ArtifactRef[] = []
    const off = stage.bridge.onOpenArtifact('m1', (a) => got.push(a))
    await stage.bridge.openArtifact('h1', plan)
    expect(got).toEqual([plan])
    off()
    await stage.bridge.openArtifact('m1', { ...plan, version: 4 })
    expect(got).toEqual([plan])
  })
})
