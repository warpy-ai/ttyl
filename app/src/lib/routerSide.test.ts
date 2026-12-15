import { expect, test } from 'bun:test'
import { readSides, sideOf, withSide, writeSides } from './routerSide.ts'

test('the old one-flag key is every workspace start', () => {
  expect(sideOf(readSides('1'), 3)).toEqual({ open: true, tab: 'details' })
  expect(sideOf(readSides('0'), 3)).toEqual({ open: false, tab: 'details' })
  expect(sideOf(readSides(null), 1).open).toBe(false)
})

test('each workspace keeps its own state, and it survives a write and a read', () => {
  let s = readSides('1')
  s = withSide(s, 2, { open: false })
  s = withSide(s, 3, { tab: 'crew' })
  const back = readSides(writeSides(s))
  expect(sideOf(back, 2)).toEqual({ open: false, tab: 'details' })
  expect(sideOf(back, 3)).toEqual({ open: true, tab: 'crew' })
  expect(sideOf(back, 9).open).toBe(true)
})

test('junk in storage falls back', () => {
  expect(sideOf(readSides('{nope'), 1)).toEqual({ open: false, tab: 'details' })
  expect(sideOf(readSides('{"1":{"open":true,"tab":"x"}}'), 1)).toEqual({ open: true, tab: 'details' })
})
