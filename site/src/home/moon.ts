// The Full moon intro from the iPhone's splash (docs/designs/splash.html,
// concept A). A dithered field of mate tints develops, the crescent waxes
// full, and the moon opens on a spectral rim to show the window. Then the
// field thins to a quiet wallpaper: the splash is loud for a second, the page
// is not. `frame(t)` draws one moment, `t` in seconds on the splash's clock.

type RGB = [number, number, number]

export type Stage = {
  vis: HTMLElement
  field: HTMLCanvasElement
  fx: HTMLCanvasElement
  mark: SVGSVGElement
  shade: SVGCircleElement
  orb: SVGCircleElement
  win: HTMLElement
}

const rgb = (h: string): RGB => {
  const n = parseInt(h.trim().slice(1), 16)
  return [n >> 16, (n >> 8) & 255, n & 255]
}

const BAYER8 = [0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22,
  3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21]
const bayer = (i: number, j: number, k = 0) => (BAYER8[((j + 3 * k) & 7) * 8 + ((i + 5 * k) & 7)]! + 0.5) / 64
const clamp01 = (x: number) => Math.min(1, Math.max(0, x))
const smooth = (x: number) => {
  x = clamp01(x)
  return x * x * (3 - 2 * x)
}
const inOut = (x: number) => {
  x = clamp01(x)
  return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2
}

const MOON = { x: 35.77, y: 32, r: 21 }
const CREAM = [rgb('#fff3d6'), rgb('#d9bf86')]
/** Pools of mate tints: tint slot, centre (fractions of the pane), reach, drift phase. */
const POOLS = [[4, 0.9, 0.08, 0.34, 0], [0, 0.06, 0.18, 0.36, 1.3], [5, 0.5, 0.5, 0.24, 2.1], [3, 0.04, 0.9, 0.36, 3.4], [6, 0.97, 0.78, 0.3, 4.2], [2, 0.6, 1.06, 0.3, 5], [1, 0.3, -0.04, 0.26, 2.7]] as const
const SPECTRUM = [1, 5, 0, 4, 3, 6, 2]
/** CSS pixels per dither cell. */
const PX = 4
const LIFT = 0.8
const REVEAL = 0.55
const SETTLE = 0.7
export const END = LIFT + REVEAL
export const FINAL = END + SETTLE
/** Seconds of page time per second of the splash's clock. */
export const SPEED = 1.3

type Palette = { tints: RGB[]; glow: RGB; dens: number }

/** The page's tints for this scheme, read from its CSS. */
export function palette(dark: boolean): Palette {
  const cs = getComputedStyle(document.documentElement)
  return {
    tints: Array.from({ length: 9 }, (_, i) => rgb(cs.getPropertyValue(`--tint-${i + 1}`))),
    glow: rgb(dark ? '#fff3d6' : '#ffffff'),
    dens: dark ? 0.62 : 0.5,
  }
}

function fieldCell(p: Palette, x: number, y: number, t: number, i: number, j: number, develop: number, W: number, H: number) {
  let a = -1, wa = 0, b = -1, wb = 0, sum = 0
  const span = Math.max(H, W * 0.62)
  for (let n = 0; n < POOLS.length; n++) {
    const [, px, py, reach, ph] = POOLS[n]!
    const cx = (px + 0.02 * Math.cos(t * 1.1 + ph)) * W, cy = (py + 0.025 * Math.sin(t * 0.9 + ph)) * H
    const w = Math.exp(-(((x - cx) ** 2 + (y - cy) ** 2) / (reach * span) ** 2))
    sum += w
    if (w > wa) {
      b = a; wb = wa; a = n; wa = w
    } else if (w > wb) {
      b = n; wb = w
    }
  }
  const density = (1 - Math.exp(-2.2 * sum)) * develop * p.dens
  if (density <= bayer(i, j)) return null
  const pick = b >= 0 && wb / (wa + wb) > bayer(i, j, 1) * 0.5 + 0.25 ? b : a
  return p.tints[POOLS[pick]![0]]!
}

const spectral = (p: Palette, s: number, i: number, j: number) => {
  const f = clamp01(s) * (SPECTRUM.length - 1), k = Math.floor(f)
  return p.tints[SPECTRUM[Math.min(SPECTRUM.length - 1, k + (f - k > bayer(i, j, 2) ? 1 : 0))]!]!
}

/** Paints a canvas one dither cell per pixel; `fn` gives a cell's colour or nothing. */
function cells(cv: HTMLCanvasElement, fn: (i: number, j: number, x: number, y: number, W: number, H: number) => RGB | null) {
  const W = cv.clientWidth, H = cv.clientHeight, cols = Math.ceil(W / PX), rows = Math.ceil(H / PX)
  if (!W) return
  if (cv.width !== cols || cv.height !== rows) {
    cv.width = cols
    cv.height = rows
  }
  const g = cv.getContext('2d')!, img = g.createImageData(cols, rows), px = img.data
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) {
      const c = fn(i, j, (i + 0.5) * (W / cols), (j + 0.5) * (H / rows), W, H)
      if (!c) continue
      const o = (j * cols + i) * 4
      px[o] = c[0]; px[o + 1] = c[1]; px[o + 2] = c[2]; px[o + 3] = 255
    }
  g.putImageData(img, 0, 0)
}

export function frame(s: Stage, p: Palette, t: number) {
  const W = s.vis.clientWidth, H = s.vis.clientHeight, k = Math.max(1.6, Math.min(3, Math.min(W, H) / 230))
  const CX = W / 2, CY = H / 2, mx = CX + (MOON.x - 32) * k
  const develop = smooth(t / 0.32), appear = smooth((t - 0.05) / 0.28), wax = inOut((t - 0.34) / 0.4)
  const u = clamp01((t - LIFT) / REVEAL), R0 = MOON.r * k, far = Math.hypot(Math.max(mx, W - mx), Math.max(CY, H - CY)) + 30
  const R = R0 + (far - R0) * u ** 2, rim = 9 * k, open = clamp01((t - LIFT) / 0.16)
  const settle = 1 - 0.58 * smooth((t - END + 0.15) / SETTLE)
  cells(s.field, (i, j, x, y, w, h) => fieldCell(p, x, y, Math.min(t, END), i, j, develop * settle, w, h))
  if (t >= END) {
    s.fx.style.display = 'none'
    s.mark.style.display = 'none'
    s.win.style.clipPath = ''
    s.win.style.opacity = '1'
    return
  }
  s.fx.style.display = ''
  s.mark.style.display = ''
  if (t < LIFT) {
    cells(s.fx, (i, j, x, y) => {
      const d = Math.hypot(x - mx, y - CY), reach = (32 + 15 * wax) * k
      return (0.55 * appear + 0.2 * wax) * Math.exp(-((d / reach) ** 2)) > bayer(i, j, 3) ? p.glow : null
    })
    const size = 64 * k * (0.94 + 0.06 * appear)
    Object.assign(s.mark.style, { width: `${size}px`, height: `${size}px`, left: `${CX - size / 2}px`, top: `${CY - size / 2}px`, opacity: String(appear) })
    s.shade.setAttribute('cx', String(44.5 + wax * 34))
    s.shade.setAttribute('cy', String(27.5 - wax * 14))
    s.orb.setAttribute('cx', String(41 + wax * 20))
    s.orb.setAttribute('cy', String(31 - wax * 8))
    s.orb.style.opacity = String(1 - wax)
    s.win.style.opacity = '0'
    return
  }
  s.mark.style.display = 'none'
  s.win.style.opacity = '1'
  const wr = s.win.getBoundingClientRect(), vr = s.vis.getBoundingClientRect()
  s.win.style.clipPath = `circle(${Math.max(0, R - rim * 0.4)}px at ${mx - (wr.left - vr.left)}px ${CY - (wr.top - vr.top)}px)`
  cells(s.fx, (i, j, x, y) => {
    const r = Math.hypot(x - mx, y - CY)
    if (r < R - rim * 0.4) return 1 - open > bayer(i, j, 4) ? CREAM[r / R > bayer(i, j, 2) ? 1 : 0]! : null
    if (r < R + rim * 0.6) {
      const q = (r - (R - rim * 0.4)) / rim
      return 1 - q * 0.7 > bayer(i, j, 5) ? spectral(p, q, i, j) : null
    }
    return null
  })
}
