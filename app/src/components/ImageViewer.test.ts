import { describe, expect, test } from 'bun:test'
import { onPicture, zoomAt } from './ImageViewer.tsx'
import { gridOf } from './ImageGrid.tsx'

describe('zoomAt', () => {
  test('zooming keeps the point under the pointer where it is', () => {
    const v = zoomAt({ s: 1, x: 0, y: 0 }, 2, { x: 100, y: -40 })
    expect(v).toEqual({ s: 2, x: -100, y: 40 })
    // The image point that was under (100, -40) is still there: x + s * q.
    const q = (100 - 0) / 1
    expect(v.x + v.s * q).toBe(100)
  })
  test('back to fit size centres the image again', () => {
    expect(zoomAt({ s: 3, x: 50, y: 20 }, 0.5, { x: 10, y: 10 })).toEqual({ s: 1, x: 0, y: 0 })
  })
  test('stops at 8x', () => {
    expect(zoomAt({ s: 6, x: 0, y: 0 }, 20, { x: 0, y: 0 }).s).toBe(8)
  })
})

describe('gridOf', () => {
  test('one image shows alone, more go two across', () => {
    expect(gridOf(1)).toEqual({ shown: 1, more: 0, cols: 1 })
    expect(gridOf(3)).toEqual({ shown: 3, more: 0, cols: 2 })
    expect(gridOf(4)).toEqual({ shown: 4, more: 0, cols: 2 })
  })
  test('past four the last tile counts the rest', () => {
    expect(gridOf(7)).toEqual({ shown: 4, more: 3, cols: 2 })
  })
})

describe('onPicture', () => {
  const box = { left: 0, top: 0, width: 400, height: 200 }
  test('the margin a wide image leaves in a tall-ish box is the backdrop', () => {
    // 100x100 drawn in 400x200: a 200x200 square centred, so x 100..300.
    expect(onPicture(box, { w: 100, h: 100 }, { x: 50, y: 100 })).toBe(false)
    expect(onPicture(box, { w: 100, h: 100 }, { x: 200, y: 100 })).toBe(true)
  })
  test('an image with no natural size counts its whole box', () => {
    expect(onPicture(box, { w: 0, h: 0 }, { x: 5, y: 5 })).toBe(true)
    expect(onPicture(box, { w: 0, h: 0 }, { x: 500, y: 5 })).toBe(false)
  })
})
