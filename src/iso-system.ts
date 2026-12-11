import { type Frame, type Rect, setCell, type StyleInput, text, truncate } from "tui"
import { clamp, formatBytesCompact, formatPercent, formatRate } from "./format.ts"
import type { PixelClip, PixelSurface } from "./pixel.ts"
import { mixHex, type Palette, thermalCoreHex } from "./themes.ts"
import type { AppState } from "./types.ts"

const BRAILLE_BITS: readonly number[] = [0x01, 0x08, 0x02, 0x10, 0x04, 0x20, 0x40, 0x80]
const MASK_RGB = 0xffffff

/**
 * 2x4 sub-pixel Braille overlay composited on top of the solid-shaded half-block PixelSurface.
 * Each non-empty Braille cell inherits the exact shaded surface color underneath as its background,
 * pairing solid 3D volumes with 4x finer sub-pixel outlines, hex borders, floor grids, and arcs.
 */
export interface BrailleOverlay {
  readonly reset: (rect: Rect) => void
  readonly dotFromPx: (px: number, py: number, rgbHex: number, priority?: number) => void
  readonly occludeFloorPx: (px: number, py: number) => void
  readonly lineFromPx: (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    rgbHex: number,
    priority?: number,
    dashed?: boolean,
  ) => void
  readonly flush: (frame: Frame, surface: PixelSurface) => void
}

export function createBrailleOverlay(): BrailleOverlay {
  let mask = new Uint8Array(0)
  let color = new Uint32Array(0)
  let prio = new Uint8Array(0)
  let cols = 0
  let rows = 0
  let ox = 0
  let oy = 0

  const reset = (rect: Rect) => {
    ox = rect.x
    oy = rect.y
    const total = Math.max(0, rect.columns * rect.rows)
    if (cols !== rect.columns || rows !== rect.rows) {
      cols = rect.columns
      rows = rect.rows
      mask = new Uint8Array(total)
      color = new Uint32Array(total)
      prio = new Uint8Array(total)
    } else {
      mask.fill(0)
      prio.fill(0)
    }
  }

  const dotFromPx = (px: number, py: number, rgbHex: number, priority = 1) => {
    const bx = Math.floor((px - ox) * 2)
    const by = Math.floor((py - oy * 2) * 2)
    if (bx < 0 || by < 0 || bx >= cols * 2 || by >= rows * 4) {
      return
    }
    const idx = (by >> 2) * cols + (bx >> 1)
    const bit = BRAILLE_BITS[((by & 3) << 1) | (bx & 1)] ?? 0
    mask[idx] = (mask[idx] ?? 0) | bit
    if (priority >= (prio[idx] ?? 0)) {
      prio[idx] = priority
      color[idx] = rgbHex & MASK_RGB
    }
  }

  const occludeFloorPx = (px: number, py: number) => {
    const col = Math.floor(px) - ox
    const row = Math.floor(py / 2) - oy
    if (col < 0 || row < 0 || col >= cols || row >= rows) {
      return
    }
    const idx = row * cols + col
    if ((prio[idx] ?? 0) === 0) {
      mask[idx] = 0
    }
  }

  const lineFromPx = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    rgbHex: number,
    priority = 1,
    dashed = false,
  ) => {
    const steps = Math.max(2, Math.ceil(Math.hypot((x1 - x0) * 2, (y1 - y0) * 2) * 1.15))
    const stride = dashed ? 2 : 1
    for (let i = 0; i <= steps; i += stride) {
      const t = i / steps
      dotFromPx(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, rgbHex, priority)
    }
  }

  const flush = (frame: Frame, surface: PixelSurface) => {
    for (let r = 0; r < rows; r++) {
      const rowOff = r * cols
      const screenY = oy + r
      if (screenY < 0 || screenY >= frame.rect.rows) {
        continue
      }
      for (let c = 0; c < cols; c++) {
        const m = mask[rowOff + c] ?? 0
        if (m === 0) {
          continue
        }
        const screenX = ox + c
        if (screenX < 0 || screenX >= frame.rect.columns) {
          continue
        }
        const bgHex = surface.cellColor(screenX, screenY)
        const fgHex = color[rowOff + c] ?? 0xffffff
        setCell(frame.cells, screenX, screenY, 0x2800 | m, frame.styles.rgb(fgHex, bgHex))
      }
    }
  }

  return { reset, dotFromPx, occludeFloorPx, lineFromPx, flush }
}

/**
 * Point-in-pointy-top hexagon test in normalized local coords `(lx, ly)` where `rx` is horizontal
 * half-width and `ry` is vertical half-height.
 */
function insidePointyHex(lx: number, ly: number, rx: number, ry: number): boolean {
  const ax = Math.abs(lx) / Math.max(0.5, rx)
  const ay = Math.abs(ly) / Math.max(0.5, ry)
  if (ax > 1 || ay > 1) {
    return false
  }
  return ax * 0.5 + ay <= 1.0
}

/**
 * Renders the CPU cores as a sculpted Hexagonal Honeycomb Silicon Die:
 * - Solid shaded pointy-top hexagons in an offset honeycomb lattice
 * - Radial ambient thermal glow bleeding onto the wafer substrate
 * - Crisp 2x4 Braille hexagonal rim edges composited over the shaded surface
 * - Exact hexagonal mouse hover hit-testing
 */
export function drawHexSiliconDie(
  surface: PixelSurface,
  overlay: BrailleOverlay,
  rect: Rect,
  cores: readonly number[],
  timeSec: number,
  pointerX: number,
  pointerY: number,
  palette: Palette,
): { readonly hoveredCore: number; readonly hoveredUsage: number } {
  const count = cores.length
  if (count === 0 || rect.columns < 14 || rect.rows < 5) {
    return { hoveredCore: -1, hoveredUsage: 0 }
  }

  const leftPx = rect.x + 2
  const rightPx = rect.x + rect.columns - 2
  const topPx = (rect.y + 3) * 2
  const bottomPx = (rect.y + rect.rows - 2) * 2
  const availW = rightPx - leftPx
  const availH = bottomPx - topPx
  if (availW < 10 || availH < 6) {
    return { hoveredCore: -1, hoveredUsage: 0 }
  }

  // Pick honeycomb columns that maximize hex radius while fitting all cores cleanly.
  let bestCols = Math.min(count, 4)
  let bestR = 0
  const maxCols = Math.min(count, Math.max(2, Math.floor(availW / 4)))
  for (let c = 2; c <= maxCols; c++) {
    const rCount = Math.ceil(count / c)
    const hasOffset = rCount > 1 ? 0.5 : 0
    const rxFit = availW / ((c + hasOffset) * 2.18)
    const ryFit = availH / (rCount * 1.62 + 0.55)
    const radius = Math.min(rxFit, ryFit)
    if (radius > bestR) {
      bestR = radius
      bestCols = c
    }
  }

  const gridCols = bestCols
  const gridRows = Math.ceil(count / gridCols)
  const rx = Math.max(2.0, Math.min(5.2, bestR * 1.06))
  const ry = Math.max(2.0, Math.min(5.2, bestR * 1.08))
  const stepX = rx * 2.16
  const stepY = ry * 1.62

  const hasStagger = gridRows > 1
  const totalW = (gridCols - 1) * stepX + rx * 2 + (hasStagger ? stepX * 0.5 : 0)
  const totalH = (gridRows - 1) * stepY + ry * 2
  const originX = leftPx + (availW - totalW) * 0.5 + rx
  const originY = topPx + (availH - totalH) * 0.5 + ry

  const dieClip: PixelClip = {
    left: rect.x + 1,
    top: (rect.y + 2) * 2,
    right: rect.x + rect.columns - 1,
    bottom: (rect.y + rect.rows - 1) * 2,
  }

  let hoveredCore = -1
  let hoveredUsage = 0

  // Precompute honeycomb centers so we can run glow pass -> solid fill pass -> Braille rim pass.
  const cxList: number[] = []
  const cyList: number[] = []
  for (let i = 0; i < count; i++) {
    const col = i % gridCols
    const row = Math.floor(i / gridCols)
    const stagger = row % 2 === 1 ? stepX * 0.5 : 0
    cxList.push(originX + col * stepX + stagger)
    cyList.push(originY + row * stepY)
  }

  // Pass 1: Ambient radial thermal bleed on the wafer substrate from busy cores.
  for (let i = 0; i < count; i++) {
    const usage = clamp(cores[i] ?? 0, 0, 1)
    if (usage < 0.22) {
      continue
    }
    const cx = cxList[i] ?? originX
    const cy = cyList[i] ?? originY
    const pulse = 0.88 + 0.12 * Math.sin(timeSec * 2.2 + i * 0.9)
    surface.glow(cx, cy, Math.max(rx, ry) * 1.85, thermalCoreHex(usage, palette), usage * 0.34 * pulse, dieClip)
  }

  // Pass 2: Sculpted solid-shaded pointy-top hexagons + 2x4 Braille hexagonal borders.
  const ptrPy = pointerY * 2 + 0.5
  for (let i = 0; i < count; i++) {
    const usage = clamp(cores[i] ?? 0, 0, 1)
    const cx = cxList[i] ?? originX
    const cy = cyList[i] ?? originY

    const isHovered =
      pointerX >= 0 && insidePointyHex(pointerX + 0.5 - cx, ptrPy - cy, rx + 0.4, ry + 0.5)
    if (isHovered) {
      hoveredCore = i
      hoveredUsage = usage
    }

    const baseColor = thermalCoreHex(usage, palette)
    const brightCore = mixHex(baseColor, palette.whiteHex, 0.28 + usage * 0.26)
    const shadowEdge = mixHex(baseColor, palette.bgHex, 0.34)

    const x0 = Math.max(dieClip.left, Math.floor(cx - rx - 0.5))
    const x1 = Math.min(dieClip.right - 1, Math.ceil(cx + rx + 0.5))
    const y0 = Math.max(dieClip.top, Math.floor(cy - ry - 0.5))
    const y1 = Math.min(dieClip.bottom - 1, Math.ceil(cy + ry + 0.5))

    const fillRx = Math.max(1.2, rx - 0.38)
    const fillRy = Math.max(1.2, ry - 0.38)
    for (let py = y0; py <= y1; py++) {
      for (let px = x0; px <= x1; px++) {
        const lx = px + 0.5 - cx
        const ly = py + 0.5 - cy
        if (!insidePointyHex(lx, ly, fillRx, fillRy)) {
          continue
        }
        const nx = lx / rx
        const ny = ly / ry
        const dist = Math.hypot(nx, ny)
        // Directional upper-left bevel + gentle constant-frequency thermal shimmer.
        const bevel = clamp((-nx * 0.4 - ny * 0.55) * 0.32, -0.25, 0.3)
        const shimmer = (0.04 + usage * 0.05) * Math.sin(timeSec * 2.1 + i * 1.1 + nx * 2.0)
        const centerGlow = clamp(1 - dist * 0.65 + shimmer, 0, 1)
        let tone = mixHex(baseColor, brightCore, centerGlow * (0.35 + usage * 0.6))
        tone = bevel >= 0 ? mixHex(tone, palette.whiteHex, bevel * 0.45) : mixHex(tone, shadowEdge, -bevel)
        if (isHovered) {
          tone = mixHex(tone, palette.whiteHex, 0.4)
        }
        surface.dotSmooth(px, py, tone)
      }
    }

    // Crisp 6-edge 2x4 Braille outline around each hexagon.
    const verts: readonly (readonly [number, number])[] = [
      [cx, cy - ry],
      [cx + rx, cy - ry * 0.5],
      [cx + rx, cy + ry * 0.5],
      [cx, cy + ry],
      [cx - rx, cy + ry * 0.5],
      [cx - rx, cy - ry * 0.5],
    ]
    const rimColor = isHovered
      ? palette.whiteHex
      : mixHex(baseColor, palette.whiteHex, 0.25 + usage * 0.35)
    const rimPrio = isHovered ? 5 : 2
    for (let e = 0; e < 6; e++) {
      const a = verts[e]
      const b = verts[(e + 1) % 6]
      if (a && b) {
        overlay.lineFromPx(a[0], a[1], b[0], b[1], rimColor, rimPrio)
      }
    }
  }

  return { hoveredCore, hoveredUsage }
}

// ---------------------------------------------------------------------------
// Isometric 3D System Topology Stage (inspired by `~/.fx/hud/src/iso-stage.ts`)
// ---------------------------------------------------------------------------

interface IsoCam {
  readonly originX: number
  readonly originY: number
  readonly scale: number
  readonly tilt: number
  readonly yawRad: number
  readonly clip: PixelClip
  readonly overlay: BrailleOverlay
}

function projectIso(
  cam: IsoCam,
  wx: number,
  wy: number,
  wz: number,
): { readonly px: number; readonly py: number } {
  const cx = wx - 10
  const cy = wy - 10
  const cos = Math.cos(cam.yawRad)
  const sin = Math.sin(cam.yawRad)
  const rx = cx * cos - cy * sin + 10
  const ry = cx * sin + cy * cos + 10
  return {
    px: cam.originX + (rx - ry) * cam.scale,
    py: cam.originY + (rx + ry) * cam.tilt * cam.scale - wz * cam.scale,
  }
}

function isoShades(
  hex: number,
  bgHex: number,
  whiteHex: number,
): { readonly top: number; readonly left: number; readonly right: number } {
  return {
    top: mixHex(hex, whiteHex, 0.24),
    left: mixHex(hex, bgHex, 0.16),
    right: mixHex(hex, bgHex, 0.44),
  }
}

function drawIsoShadow(
  surface: PixelSurface,
  cam: IsoCam,
  wx: number,
  wy: number,
  side: number,
  baseZ: number,
  tall: number,
): void {
  if (tall <= 0.3) {
    return
  }
  const reach = Math.max(1, Math.round(tall * 0.42))
  const halfSpan = Math.max(1, Math.round(side * cam.scale * 0.5))
  for (let step = 1; step <= reach; step += 2) {
    const { px: nx, py: ny } = projectIso(cam, wx + step * 0.7, wy + step * 0.25, baseZ)
    const fade = 0.22 * (1 - step / (reach + 2))
    for (let dx = -halfSpan; dx < halfSpan; dx++) {
      const px = Math.round(nx + dx)
      if (px < cam.clip.left || px >= cam.clip.right) {
        continue
      }
      const lean = Math.abs(dx + 0.5) * cam.tilt
      const from = Math.round(ny + lean)
      const to = Math.round(ny + halfSpan * 2 * cam.tilt - lean)
      for (let py = from; py < to; py++) {
        if (py >= cam.clip.top && py < cam.clip.bottom) {
          surface.dot(px, py, 0x000000, fade)
        }
      }
    }
  }
}

function drawSolidIsoBox(
  surface: PixelSurface,
  cam: IsoCam,
  wx: number,
  wy: number,
  side: number,
  baseZ: number,
  tall: number,
  hex: number,
  palette: Palette,
  lit = 0,
): void {
  if (tall <= 0.15) {
    return
  }
  const shades = isoShades(hex, palette.bgHex, palette.whiteHex)
  const { px: nx, py: ny } = projectIso(cam, wx, wy, baseZ + tall)
  const halfSpan = Math.max(1, Math.round(side * cam.scale * 0.5))
  const down = Math.max(1, Math.round(tall * cam.scale))

  for (let dx = -halfSpan; dx < halfSpan; dx++) {
    const px = Math.round(nx + dx)
    if (px < cam.clip.left || px >= cam.clip.right) {
      continue
    }
    const lean = Math.abs(dx + 0.5) * cam.tilt
    const from = Math.round(ny + lean)
    const to = Math.round(ny + halfSpan * 2 * cam.tilt - lean)
    const topSpan = Math.max(1, to - from)

    for (let py = from; py < to; py++) {
      if (py >= cam.clip.top && py < cam.clip.bottom) {
        const across = (py - from) / topSpan
        const rim = py === from ? 0.28 : (1 - across) * 0.14
        surface.dotSmooth(px, py, mixHex(shades.top, palette.whiteHex, Math.min(1, rim + lit)))
        cam.overlay.occludeFloorPx(px, py)
      }
    }

    const face = dx < 0 ? shades.left : shades.right
    const edgeFactor = Math.abs(dx + 0.5) / Math.max(1, halfSpan)
    for (let step = 0; step < down; step++) {
      const py = to + step
      if (py >= cam.clip.top && py < cam.clip.bottom) {
        const vertFrac = step / Math.max(1, down)
        const shade =
          step === 0 ? -0.22 : vertFrac * 0.4 + (1 - edgeFactor) * (dx < 0 ? -0.05 : 0.08)
        const shaded =
          shade < 0 ? mixHex(face, palette.whiteHex, -shade) : mixHex(face, 0x000000, shade)
        surface.dotSmooth(px, py, mixHex(shaded, palette.whiteHex, lit * 0.5))
        cam.overlay.occludeFloorPx(px, py)
      }
    }
  }

  // Crisp 2x4 Braille bevel outline on the top diamond and front vertical ridges.
  const h = side * 0.5
  const topZ = baseZ + tall
  const n = projectIso(cam, wx - h, wy - h, topZ)
  const e = projectIso(cam, wx + h, wy - h, topZ)
  const s = projectIso(cam, wx + h, wy + h, topZ)
  const w = projectIso(cam, wx - h, wy + h, topZ)
  const sBot = projectIso(cam, wx + h, wy + h, baseZ)
  const rimHex = mixHex(hex, palette.whiteHex, 0.42)
  cam.overlay.lineFromPx(n.px, n.py, e.px, e.py, rimHex, 3)
  cam.overlay.lineFromPx(e.px, e.py, s.px, s.py, rimHex, 3)
  cam.overlay.lineFromPx(s.px, s.py, w.px, w.py, rimHex, 3)
  cam.overlay.lineFromPx(w.px, w.py, n.px, n.py, rimHex, 3)
  cam.overlay.lineFromPx(s.px, s.py, sBot.px, sBot.py, mixHex(hex, palette.whiteHex, 0.2), 2)
}

function drawIsoRing(
  cam: IsoCam,
  wx: number,
  wy: number,
  side: number,
  wz: number,
  color: number,
  dashed = true,
): void {
  const h = side * 0.5
  const pts = [
    projectIso(cam, wx - h, wy - h, wz),
    projectIso(cam, wx + h, wy - h, wz),
    projectIso(cam, wx + h, wy + h, wz),
    projectIso(cam, wx - h, wy + h, wz),
  ]
  for (let i = 0; i < 4; i++) {
    const a = pts[i]
    const b = pts[(i + 1) % 4]
    if (a && b) {
      cam.overlay.lineFromPx(a.px, a.py, b.px, b.py, color, 2, dashed)
    }
  }
}

function drawDataArc(
  surface: PixelSurface,
  cam: IsoCam,
  from: readonly [number, number, number],
  to: readonly [number, number, number],
  arcHeight: number,
  phase: number,
  color: number,
  whiteHex: number,
  count = 3,
): void {
  // Subtle faint dashed conduit arc on the Braille overlay.
  let prev = projectIso(cam, from[0], from[1], from[2])
  const segs = 12
  const wireColor = mixHex(color, 0x1a2332, 0.55)
  for (let i = 1; i <= segs; i++) {
    const t = i / segs
    const wx = from[0] + (to[0] - from[0]) * t
    const wy = from[1] + (to[1] - from[1]) * t
    const wz = from[2] + (to[2] - from[2]) * t + Math.sin(t * Math.PI) * arcHeight
    const pt = projectIso(cam, wx, wy, wz)
    if (i % 2 === 1) {
      cam.overlay.lineFromPx(prev.px, prev.py, pt.px, pt.py, wireColor, 1, true)
    }
    prev = pt
  }

  // Luminous flying telemetry packets along the 3D parabolic arc.
  for (let p = 0; p < count; p++) {
    const t = (phase + p / count) % 1
    const wx = from[0] + (to[0] - from[0]) * t
    const wy = from[1] + (to[1] - from[1]) * t
    const wz = from[2] + (to[2] - from[2]) * t + Math.sin(t * Math.PI) * arcHeight
    const head = projectIso(cam, wx, wy, wz)
    surface.glow(head.px, head.py, 2.2, color, 0.55, cam.clip)
    cam.overlay.dotFromPx(head.px, head.py, mixHex(color, whiteHex, 0.55), 5)
    const tBack = Math.max(0, t - 0.06)
    const tail = projectIso(
      cam,
      from[0] + (to[0] - from[0]) * tBack,
      from[1] + (to[1] - from[1]) * tBack,
      from[2] + (to[2] - from[2]) * tBack + Math.sin(tBack * Math.PI) * arcHeight,
    )
    cam.overlay.lineFromPx(tail.px, tail.py, head.px, head.py, color, 4)
  }
}

export interface IsoStageLabels {
  readonly cpu: { readonly x: number; readonly y: number; readonly text: string }
  readonly mem: { readonly x: number; readonly y: number; readonly text: string }
  readonly disk: { readonly x: number; readonly y: number; readonly text: string }
  readonly net: { readonly x: number; readonly y: number; readonly text: string }
}

/**
 * Draws the 3D Sculptural Isometric System Stage onto `surface` and `overlay`, returning screen
 * coordinates for crisp text callout badges drawn after flush.
 */
export function drawIsoSystemStage(
  surface: PixelSurface,
  overlay: BrailleOverlay,
  rect: Rect,
  state: AppState,
  smoothedCores: readonly number[],
  smoothCpu: number,
  smoothMem: number,
  smoothNet: number,
  isoPhase: number,
  palette: Palette,
): IsoStageLabels | null {
  if (rect.columns < 34 || rect.rows < 8) {
    return null
  }

  const clip: PixelClip = {
    left: rect.x + 1,
    top: (rect.y + 2) * 2,
    right: rect.x + rect.columns - 1,
    bottom: (rect.y + rect.rows - 1) * 2,
  }
  const availW = clip.right - clip.left
  const availH = clip.bottom - clip.top
  const scale = clamp(Math.min(availW / 23, availH / 18.5), 1.0, 3.1)
  const tilt = 0.5
  const yawRad = 0.06 * Math.sin(isoPhase * 0.45)

  const cam: IsoCam = {
    originX: clip.left + availW * 0.5,
    originY: clip.top + availH * 0.14,
    scale,
    tilt,
    yawRad,
    clip,
    overlay,
  }

  // 1. Perspective isometric Braille floor grid (priority 0 so solid boxes occlude it cleanly).
  const gridColor = mixHex(palette.panelHex, palette.mutedHex, 0.28)
  for (let g = 2; g <= 18; g += 2) {
    const a = projectIso(cam, g, 2, 0)
    const b = projectIso(cam, g, 18, 0)
    overlay.lineFromPx(a.px, a.py, b.px, b.py, gridColor, 0, true)
    const c = projectIso(cam, 2, g, 0)
    const d = projectIso(cam, 18, g, 0)
    overlay.lineFromPx(c.px, c.py, d.px, d.py, gridColor, 0, true)
  }

  // 2. Compute live subsystem heights from real OS telemetry.
  const snap = state.snapshot
  const mem = snap.memory
  const memTotal = Math.max(1, mem.totalBytes)
  const appH = clamp((mem.appBytes / memTotal) * 6.2, 0.35, 5.5)
  const wiredH = clamp((mem.wiredBytes / memTotal) * 6.2, 0.25, 3.0)
  const compH = clamp((mem.compressedBytes / memTotal) * 6.2, 0.15, 2.5)
  const diskRatio = snap.disks[0]?.ratio ?? 0.3
  const diskH = clamp(0.8 + diskRatio * 5.2, 0.8, 6.0)
  const rxNorm = clamp(Math.log10(1 + snap.network.rxBytesPerSec / 4096) / 4.5, 0.08, 1)
  const txNorm = clamp(Math.log10(1 + snap.network.txBytesPerSec / 4096) / 4.5, 0.06, 1)

  // Group CPU cores into a 2x2 sculptural cluster of 4 live pillars.
  const clusterCount = 4
  const clusterLoads: number[] = [0, 0, 0, 0]
  if (smoothedCores.length > 0) {
    const perCluster = Math.max(1, Math.ceil(smoothedCores.length / clusterCount))
    for (let c = 0; c < clusterCount; c++) {
      let sum = 0
      let n = 0
      for (let k = c * perCluster; k < Math.min(smoothedCores.length, (c + 1) * perCluster); k++) {
        sum += smoothedCores[k] ?? 0
        n += 1
      }
      clusterLoads[c] = n > 0 ? sum / n : smoothCpu
    }
  } else {
    clusterLoads.fill(smoothCpu)
  }

  // 3. Draw back-to-front (painter's order: small wx + wy first!).
  // A. CPU Core Cluster (back-center around wx=6, wy=6)
  const cpuPos: readonly (readonly [number, number])[] = [
    [5.2, 5.2],
    [7.4, 5.2],
    [5.2, 7.4],
    [7.4, 7.4],
  ]
  const cpuCenter = projectIso(cam, 6.3, 6.3, 0)
  surface.glow(cpuCenter.px, cpuCenter.py, scale * 4.2, thermalCoreHex(smoothCpu, palette), 0.38, clip)
  drawIsoRing(cam, 6.3, 6.3, 5.6, 0.05, mixHex(thermalCoreHex(smoothCpu, palette), palette.whiteHex, 0.2), true)
  let maxCpuH = 1.2
  for (let i = 0; i < 4; i++) {
    const pos = cpuPos[i]
    const load = clusterLoads[i] ?? smoothCpu
    const h = clamp(0.8 + load * 5.8, 0.8, 6.6)
    if (h > maxCpuH) {
      maxCpuH = h
    }
    if (pos) {
      drawIsoShadow(surface, cam, pos[0], pos[1], 1.75, 0, h)
      drawSolidIsoBox(surface, cam, pos[0], pos[1], 1.75, 0, h, thermalCoreHex(load, palette), palette, load * 0.14)
    }
  }

  // B. Storage Monolith (back-right around wx=14.8, wy=6.2)
  const diskCenter = projectIso(cam, 14.8, 6.2, 0)
  surface.glow(diskCenter.px, diskCenter.py, scale * 3.0, palette.diskHex, 0.26, clip)
  drawIsoShadow(surface, cam, 14.8, 6.2, 2.8, 0, diskH)
  drawSolidIsoBox(surface, cam, 14.8, 6.2, 2.8, 0, diskH, palette.diskHex, palette, 0.08)

  // C. Memory Multi-Tier Stack (front-left around wx=6.2, wy=14.5)
  const memCenter = projectIso(cam, 6.2, 14.5, 0)
  surface.glow(memCenter.px, memCenter.py, scale * 3.4, palette.memAppHex, 0.28, clip)
  const memTotalH = appH + wiredH + compH
  drawIsoShadow(surface, cam, 6.2, 14.5, 3.0, 0, memTotalH)
  drawSolidIsoBox(surface, cam, 6.2, 14.5, 3.0, 0, appH, palette.memAppHex, palette, 0.06)
  drawSolidIsoBox(surface, cam, 6.2, 14.5, 2.8, appH, wiredH, palette.memWiredHex, palette, 0.08)
  drawSolidIsoBox(surface, cam, 6.2, 14.5, 2.6, appH + wiredH, compH, palette.memCompressedHex, palette, 0.12)
  drawIsoRing(cam, 6.2, 14.5, 4.2, memTotalH * 0.92, palette.memCachedHex, true)

  // D. Network Dual Conduit Towers (front-right around wx=14.6, wy=14.6)
  const rxH = clamp(0.8 + rxNorm * 4.4, 0.8, 5.2)
  const txH = clamp(0.7 + txNorm * 4.0, 0.7, 4.8)
  const netCenter = projectIso(cam, 14.6, 14.6, 0)
  surface.glow(netCenter.px, netCenter.py, scale * 3.2, palette.netRxHex, 0.3, clip)
  drawIsoShadow(surface, cam, 13.7, 14.6, 1.65, 0, rxH)
  drawSolidIsoBox(surface, cam, 13.7, 14.6, 1.65, 0, rxH, palette.netRxHex, palette, rxNorm * 0.18)
  drawIsoShadow(surface, cam, 15.7, 14.6, 1.65, 0, txH)
  drawSolidIsoBox(surface, cam, 15.7, 14.6, 1.65, 0, txH, palette.netTxHex, palette, txNorm * 0.18)

  // 4. Live 3D parabolic flying data-packet arcs connecting subsystems (continuous phase, zero jitter).
  const rxArcPhase = (isoPhase * 0.55) % 1
  drawDataArc(surface, cam, [13.7, 14.6, rxH + 0.3], [7.4, 7.4, maxCpuH * 0.75], 3.2, rxArcPhase, palette.netRxHex, palette.whiteHex, 3)
  drawDataArc(surface, cam, [6.2, 7.4, maxCpuH * 0.7], [6.2, 14.5, memTotalH + 0.2], 2.6, (isoPhase * 0.42 + 0.33) % 1, palette.memAppHex, palette.whiteHex, 2)
  drawDataArc(surface, cam, [7.4, 6.2, maxCpuH * 0.65], [14.8, 6.2, diskH + 0.2], 2.4, (isoPhase * 0.34 + 0.6) % 1, palette.diskHex, palette.whiteHex, 2)
  drawDataArc(surface, cam, [7.4, 7.4, maxCpuH * 0.55], [15.7, 14.6, txH + 0.3], 2.8, (isoPhase * 0.48 + 0.15) % 1, palette.netTxHex, palette.whiteHex, 2)

  // Compute callout label anchors in terminal cell coordinates.
  const toCell = (wx: number, wy: number, wz: number, label: string) => {
    const p = projectIso(cam, wx, wy, wz)
    const x = clamp(Math.round(p.px - label.length * 0.5), rect.x + 2, rect.x + rect.columns - label.length - 2)
    const y = clamp(Math.floor(p.py / 2), rect.y + 2, rect.y + rect.rows - 2)
    return { x, y, text: label }
  }

  return {
    cpu: toCell(6.3, 6.3, maxCpuH + 1.2, `◆ CPU ${formatPercent(smoothCpu, 0)}`),
    mem: toCell(6.2, 14.5, memTotalH + 1.1, `⟐ MEM ${formatPercent(smoothMem, 0)}`),
    disk: toCell(14.8, 6.2, diskH + 1.1, `⊞ DISK ${Math.round(diskRatio * 100)}%`),
    net: toCell(14.7, 14.6, Math.max(rxH, txH) + 1.1, `⇄ ${formatRate(snap.network.rxBytesPerSec)}`),
  }
}

export function drawIsoStageCallouts(
  frame: Frame,
  rect: Rect,
  labels: IsoStageLabels | null,
  state: AppState,
  palette: Palette,
): void {
  if (!labels) {
    return
  }
  const style = (fg: Palette["fg"]): StyleInput => ({ fg, bg: palette.panel, bold: true })
  text(frame, labels.cpu.x, labels.cpu.y, truncate(labels.cpu.text, rect.columns - 4), style(palette.accent), rect)
  text(frame, labels.mem.x, labels.mem.y, truncate(labels.mem.text, rect.columns - 4), style(palette.memApp), rect)
  text(frame, labels.disk.x, labels.disk.y, truncate(labels.disk.text, rect.columns - 4), style(palette.disk), rect)
  text(frame, labels.net.x, labels.net.y, truncate(labels.net.text, rect.columns - 4), style(palette.netRx), rect)

  const mem = state.snapshot.memory
  const sub = `App ${formatBytesCompact(mem.appBytes)} · Wired ${formatBytesCompact(mem.wiredBytes)} · Comp ${formatBytesCompact(mem.compressedBytes)}`
  text(
    frame,
    rect.x + 2,
    rect.y + rect.rows - 2,
    truncate(sub, rect.columns - 4),
    { fg: palette.faint, bg: palette.panel },
    rect,
  )
}
