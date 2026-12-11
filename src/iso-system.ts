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

  // Pick honeycomb columns that maximize clean gap-separated hex size.
  let bestCols = Math.min(count, 4)
  let bestR = 0
  const maxCols = Math.min(count, Math.max(2, Math.floor(availW / 4)))
  for (let c = 2; c <= maxCols; c++) {
    const rCount = Math.ceil(count / c)
    const hasOffset = rCount > 1 ? 0.5 : 0
    const rxFit = availW / ((c + hasOffset) * 2.38)
    const ryFit = availH / (rCount * 1.78 + 0.6)
    const radius = Math.min(rxFit, ryFit)
    if (radius > bestR) {
      bestR = radius
      bestCols = c
    }
  }

  const gridCols = bestCols
  const gridRows = Math.ceil(count / gridCols)
  const rx = Math.max(2.0, Math.min(5.0, bestR * 0.96))
  const ry = Math.max(2.0, Math.min(5.0, bestR * 0.98))
  // Generous pitch leaves clean dark wafer channels between every hex with no noisy dotted rims.
  const stepX = rx * 2.38
  const stepY = ry * 1.78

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

  const cxList: number[] = []
  const cyList: number[] = []
  for (let i = 0; i < count; i++) {
    const col = i % gridCols
    const row = Math.floor(i / gridCols)
    const stagger = row % 2 === 1 ? stepX * 0.5 : 0
    cxList.push(originX + col * stepX + stagger)
    cyList.push(originY + row * stepY)
  }

  // Pass 1: Soft radial ambient heat bleed onto the dark wafer substrate.
  for (let i = 0; i < count; i++) {
    const usage = clamp(cores[i] ?? 0, 0, 1)
    if (usage < 0.25) {
      continue
    }
    const cx = cxList[i] ?? originX
    const cy = cyList[i] ?? originY
    const pulse = 0.9 + 0.1 * Math.sin(timeSec * 2.1 + i * 0.9)
    surface.glow(cx, cy, Math.max(rx, ry) * 1.7, thermalCoreHex(usage, palette), usage * 0.26 * pulse, dieClip)
  }

  // Pass 2: Clean solid-shaded beveled hexagons (pure pixel facets, zero muddy Braille rim).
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
    const brightCore = mixHex(baseColor, palette.whiteHex, 0.26 + usage * 0.28)
    const shadowEdge = mixHex(baseColor, palette.bgHex, 0.42)

    const x0 = Math.max(dieClip.left, Math.floor(cx - rx - 0.5))
    const x1 = Math.min(dieClip.right - 1, Math.ceil(cx + rx + 0.5))
    const y0 = Math.max(dieClip.top, Math.floor(cy - ry - 0.5))
    const y1 = Math.min(dieClip.bottom - 1, Math.ceil(cy + ry + 0.5))

    for (let py = y0; py <= y1; py++) {
      for (let px = x0; px <= x1; px++) {
        const lx = px + 0.5 - cx
        const ly = py + 0.5 - cy
        if (!insidePointyHex(lx, ly, rx, ry)) {
          continue
        }
        const nx = lx / rx
        const ny = ly / ry
        const dist = Math.hypot(nx, ny)
        const edgeDist = 1 - (Math.abs(nx) * 0.5 + Math.abs(ny))
        const bevel = clamp((-nx * 0.45 - ny * 0.55) * 0.35, -0.28, 0.34)
        const shimmer = (0.04 + usage * 0.05) * Math.sin(timeSec * 2.1 + i * 1.1 + nx * 2.0)
        const centerGlow = clamp(1 - dist * 0.62 + shimmer, 0, 1)
        let tone = mixHex(baseColor, brightCore, centerGlow * (0.35 + usage * 0.6))
        tone = bevel >= 0 ? mixHex(tone, palette.whiteHex, bevel * 0.5) : mixHex(tone, shadowEdge, -bevel)
        // Subtle crisp inner highlight on top-left hex edge, dark chamfer on bottom-right edge.
        if (edgeDist < 0.16 && nx + ny < 0) {
          tone = mixHex(tone, palette.whiteHex, 0.22)
        }
        if (isHovered) {
          tone = mixHex(tone, palette.whiteHex, 0.45)
        }
        surface.dotSmooth(px, py, tone)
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
  smoothCpu: number,
  smoothMem: number,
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

  // 1. Minimal outer isometric floor frame (clean, uncluttered so towers read crisply at any size).
  const gridColor = mixHex(palette.panelHex, palette.mutedHex, 0.3)
  drawIsoRing(cam, 10, 10, 16, 0, gridColor, true)
  const midA = projectIso(cam, 10, 2, 0)
  const midB = projectIso(cam, 10, 18, 0)
  overlay.lineFromPx(midA.px, midA.py, midB.px, midB.py, gridColor, 0, true)
  const midC = projectIso(cam, 2, 10, 0)
  const midD = projectIso(cam, 18, 10, 0)
  overlay.lineFromPx(midC.px, midC.py, midD.px, midD.py, gridColor, 0, true)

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

  // 3. Draw back-to-front (painter's order: small wx + wy first!).
  // A. CPU Core Pillar (back-center around wx=6.2, wy=6.2) — one bold, readable monolith + side accent
  const cpuCenter = projectIso(cam, 6.2, 6.2, 0)
  surface.glow(cpuCenter.px, cpuCenter.py, scale * 3.8, thermalCoreHex(smoothCpu, palette), 0.34, clip)
  const maxCpuH = clamp(1.2 + smoothCpu * 5.6, 1.2, 6.8)
  drawIsoShadow(surface, cam, 6.2, 6.2, 3.2, 0, maxCpuH)
  drawSolidIsoBox(surface, cam, 6.2, 6.2, 3.2, 0, maxCpuH, thermalCoreHex(smoothCpu, palette), palette, smoothCpu * 0.14)

  // B. Storage Monolith (back-right around wx=14.8, wy=6.2)
  const diskCenter = projectIso(cam, 14.8, 6.2, 0)
  surface.glow(diskCenter.px, diskCenter.py, scale * 2.8, palette.diskHex, 0.24, clip)
  drawIsoShadow(surface, cam, 14.8, 6.2, 3.0, 0, diskH)
  drawSolidIsoBox(surface, cam, 14.8, 6.2, 3.0, 0, diskH, palette.diskHex, palette, 0.08)

  // C. Memory Multi-Tier Stack (front-left around wx=6.2, wy=14.5)
  const memCenter = projectIso(cam, 6.2, 14.5, 0)
  surface.glow(memCenter.px, memCenter.py, scale * 3.0, palette.memAppHex, 0.24, clip)
  const memTotalH = appH + wiredH + compH
  drawIsoShadow(surface, cam, 6.2, 14.5, 3.0, 0, memTotalH)
  drawSolidIsoBox(surface, cam, 6.2, 14.5, 3.0, 0, appH, palette.memAppHex, palette, 0.06)
  drawSolidIsoBox(surface, cam, 6.2, 14.5, 2.85, appH, wiredH, palette.memWiredHex, palette, 0.08)
  drawSolidIsoBox(surface, cam, 6.2, 14.5, 2.7, appH + wiredH, compH, palette.memCompressedHex, palette, 0.12)

  // D. Network Dual Conduit Towers (front-right around wx=14.6, wy=14.6)
  const rxH = clamp(0.9 + rxNorm * 4.4, 0.9, 5.3)
  const txH = clamp(0.8 + txNorm * 4.0, 0.8, 4.9)
  const netCenter = projectIso(cam, 14.6, 14.6, 0)
  surface.glow(netCenter.px, netCenter.py, scale * 2.8, palette.netRxHex, 0.26, clip)
  drawIsoShadow(surface, cam, 13.5, 14.6, 1.8, 0, rxH)
  drawSolidIsoBox(surface, cam, 13.5, 14.6, 1.8, 0, rxH, palette.netRxHex, palette, rxNorm * 0.16)
  drawIsoShadow(surface, cam, 15.8, 14.6, 1.8, 0, txH)
  drawSolidIsoBox(surface, cam, 15.8, 14.6, 1.8, 0, txH, palette.netTxHex, palette, txNorm * 0.16)

  // 4. Clean 3D parabolic flying data-packet arcs connecting subsystems (continuous phase, zero jitter).
  const rxArcPhase = (isoPhase * 0.55) % 1
  drawDataArc(surface, cam, [13.5, 14.6, rxH + 0.3], [6.2, 6.2, maxCpuH * 0.78], 3.0, rxArcPhase, palette.netRxHex, palette.whiteHex, 2)
  drawDataArc(surface, cam, [6.2, 6.2, maxCpuH * 0.72], [6.2, 14.5, memTotalH + 0.2], 2.4, (isoPhase * 0.42 + 0.33) % 1, palette.memAppHex, palette.whiteHex, 2)
  drawDataArc(surface, cam, [6.2, 6.2, maxCpuH * 0.65], [14.8, 6.2, diskH + 0.2], 2.2, (isoPhase * 0.34 + 0.6) % 1, palette.diskHex, palette.whiteHex, 2)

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
