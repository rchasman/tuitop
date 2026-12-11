import { type Frame, type Rect, setCell } from "tui"
import { clamp } from "./format.ts"
import { mixHex, type Palette, thermalCoreHex } from "./themes.ts"

const UPPER = 0x2580
const MASK_RGB = 0xffffff
// Marks a pixel as part of a smooth gradient so flush() applies 4x4 Bayer dithering.
const SMOOTH = 0x1000000
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5]

// 3x5 crisp pixel font for hero KPI numerals (digits 0-9 plus %, G, M, K, T, B).
const DIGIT_GLYPHS: readonly (readonly number[])[] = [
  [7, 5, 5, 5, 7], // 0
  [2, 6, 2, 2, 7], // 1
  [7, 1, 7, 4, 7], // 2
  [7, 1, 7, 1, 7], // 3
  [5, 5, 7, 1, 1], // 4
  [7, 4, 7, 1, 7], // 5
  [7, 4, 7, 5, 7], // 6
  [7, 1, 1, 2, 2], // 7
  [7, 5, 7, 5, 7], // 8
  [7, 5, 7, 1, 7], // 9
]

const UNIT_GLYPHS: Record<string, readonly number[]> = {
  "%": [5, 1, 2, 4, 5],
  G: [7, 4, 5, 5, 7],
  M: [5, 7, 5, 5, 5],
  K: [5, 5, 6, 5, 5],
  T: [7, 2, 2, 2, 2],
  B: [6, 5, 6, 5, 6],
}

export interface PixelClip {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

export interface PacketParticle {
  at: number
  speed: number
  lane: number
  isTx: boolean
}

export interface PixelSurface {
  readonly resize: (columns: number, rows: number, bgHex: number) => void
  readonly dot: (x: number, y: number, color: number, alpha: number) => void
  readonly block: (left: number, top: number, right: number, bottom: number, color: number) => void
  readonly card: (rect: Rect, palette: Palette, accentHex?: number, cutCorners?: boolean) => void
  readonly glow: (x: number, y: number, radius: number, color: number, strength: number, clip: PixelClip) => void
  readonly hBar: (left: number, y: number, width: number, share: number, color: number, track: number, panelHex: number) => void
  readonly segmentedBar: (left: number, y: number, width: number, segments: readonly { readonly share: number; readonly color: number }[], track: number) => void
  readonly digits: (left: number, top: number, value: string, color: number) => number
  readonly curve: (
    left: number,
    top: number,
    width: number,
    height: number,
    seriesHeights: Float32Array,
    color: number,
    fill: number,
    highlightHex: number,
    fade?: number,
  ) => void
  readonly drawThermalDie: (
    rect: Rect,
    cores: readonly number[],
    timeSec: number,
    pointerX: number,
    pointerY: number,
    palette: Palette,
  ) => { readonly hoveredCore: number; readonly hoveredUsage: number }
  readonly drawPacketFlow: (
    rect: Rect,
    rxRate: number,
    txRate: number,
    deltaMs: number,
    palette: Palette,
  ) => void
  readonly drawTelemetryWall: (
    rect: Rect,
    cpu: number,
    mem: number,
    netNorm: number,
    deltaMs: number,
    palette: Palette,
  ) => void
  readonly mark: (frame: Frame, x: number, row: number, glyph: number, color: number) => void
  readonly flush: (frame: Frame, rect: Rect) => void
  readonly flushEdges: (frame: Frame) => void
}

export function createPixelSurface(): PixelSurface {
  let pixels = new Uint32Array(0)
  let across = 0
  let down = 0

  const edgeX = new Int32Array(8192)
  const edgeY = new Float32Array(8192)
  const edgeColor = new Uint32Array(8192)
  const edgeAbove = new Uint32Array(8192)
  let edgeCount = 0

  // Deterministic pseudo-random generator for smooth packet comets.
  let seed = 42
  const nextRand = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }

  const PARTICLE_COUNT = 36
  const particles: PacketParticle[] = Array.from({ length: PARTICLE_COUNT }, (_, idx) => ({
    at: nextRand(),
    speed: 0.25 + nextRand() * 0.55,
    lane: idx % 3,
    isTx: idx % 3 === 2,
  }))

  // Continuously integrated phase for the ambient wall shader so CPU ticks never cause phase jumps.
  let wallPhase = 0

  const resize = (columns: number, rows: number, bgHex: number) => {
    across = Math.max(0, columns)
    down = Math.max(0, rows * 2)
    if (pixels.length !== across * down) {
      pixels = new Uint32Array(across * down)
    }
    pixels.fill(bgHex & MASK_RGB)
    edgeCount = 0
  }

  const dot = (x: number, y: number, color: number, alpha: number) => {
    const px = Math.floor(x)
    const py = Math.floor(y)
    if (px < 0 || py < 0 || px >= across || py >= down || alpha <= 0) {
      return
    }
    const at = py * across + px
    if (alpha >= 1) {
      pixels[at] = color & MASK_RGB
      return
    }
    const base = (pixels[at] ?? 0) & MASK_RGB
    pixels[at] = SMOOTH | mixHex(base, color & MASK_RGB, alpha)
  }

  const block = (left: number, top: number, right: number, bottom: number, color: number) => {
    const x0 = Math.max(0, Math.floor(left))
    const x1 = Math.min(across, Math.floor(right))
    const y0 = Math.max(0, Math.floor(top))
    const y1 = Math.min(down, Math.floor(bottom))
    const c = color & MASK_RGB
    for (let y = y0; y < y1; y++) {
      const rowOffset = y * across
      for (let x = x0; x < x1; x++) {
        pixels[rowOffset + x] = c
      }
    }
  }

  /** Elevated cut-corner card with a subtle top specular sheen line. */
  const card = (rect: Rect, palette: Palette, accentHex?: number, cutCorners = true) => {
    const left = rect.x
    const right = rect.x + rect.columns
    const top = rect.y * 2
    const bottom = (rect.y + rect.rows) * 2
    if (right <= left + 2 || bottom <= top + 2) {
      return
    }
    block(left, top, right, bottom, palette.panelHex)
    if (cutCorners) {
      // Cut 1-pixel corners so cards look softly rounded against the void background.
      block(left, top, left + 1, top + 1, palette.bgHex)
      block(right - 1, top, right, top + 1, palette.bgHex)
      block(left, bottom - 1, left + 1, bottom, palette.bgHex)
      block(right - 1, bottom - 1, right, bottom, palette.bgHex)
    }
    // Subtle 1-pixel specular top highlight bar.
    const sheenColor =
      accentHex !== undefined
        ? mixHex(palette.sheenHex, accentHex, 0.25)
        : palette.sheenHex
    for (let x = left + 2; x < right - 2; x++) {
      const edgeFade = Math.min(1, (x - left - 1) / 8, (right - 2 - x) / 8)
      dot(x, top, sheenColor, 0.65 * edgeFade)
    }
  }

  const glow = (
    x: number,
    y: number,
    radius: number,
    color: number,
    strength: number,
    clip: PixelClip,
  ) => {
    if (radius <= 0 || strength <= 0) {
      return
    }
    const top = Math.max(clip.top, Math.floor(y - radius))
    const bottom = Math.min(clip.bottom - 1, Math.ceil(y + radius))
    const left = Math.max(clip.left, Math.floor(x - radius))
    const right = Math.min(clip.right - 1, Math.ceil(x + radius))
    for (let py = top; py <= bottom; py++) {
      for (let px = left; px <= right; px++) {
        const dist = Math.hypot(px - x, py + 0.5 - y)
        const share = 1 - dist / radius
        if (share > 0) {
          dot(px, py, color, strength * share * share)
        }
      }
    }
  }

  const hBar = (
    left: number,
    y: number,
    width: number,
    share: number,
    color: number,
    track: number,
    panelHex: number,
  ) => {
    if (width <= 0) {
      return
    }
    block(left, y, left + width, y + 1, track)
    const filled = clamp(share, 0, 1) * width
    for (let x = 0; x < filled; x++) {
      const grad = mixHex(mixHex(color, panelHex, 0.52), color, (x + 1) / Math.max(1, filled))
      dot(left + x, y, grad, Math.min(0.999, filled - x))
    }
  }

  const segmentedBar = (
    left: number,
    y: number,
    width: number,
    segments: readonly { readonly share: number; readonly color: number }[],
    track: number,
  ) => {
    if (width <= 0) {
      return
    }
    block(left, y, left + width, y + 1, track)
    let cursor = 0
    for (let s = 0; s < segments.length; s++) {
      const seg = segments[s]
      if (!seg || seg.share <= 0) {
        continue
      }
      const w = Math.max(0, Math.round(clamp(seg.share, 0, 1) * width))
      const end = Math.min(width, cursor + w)
      for (let x = cursor; x < end; x++) {
        const t = w > 1 ? (x - cursor) / (w - 1) : 1
        const tone = mixHex(mixHex(seg.color, track, 0.3), seg.color, 0.55 + 0.45 * t)
        dot(left + x, y, tone, 0.999)
      }
      cursor = end
      if (cursor >= width) {
        break
      }
    }
  }

  const digits = (left: number, top: number, value: string, color: number): number => {
    let x = left
    for (let index = 0; index < value.length; index++) {
      const ch = value[index] ?? ""
      if (ch === "." || ch === ",") {
        block(x, top + 4, x + 1, top + (ch === "," ? 6 : 5), color)
        x += 2
        continue
      }
      if (ch === " ") {
        x += 2
        continue
      }
      const code = ch.charCodeAt(0) - 0x30
      const glyph = code >= 0 && code <= 9 ? DIGIT_GLYPHS[code] : UNIT_GLYPHS[ch]
      if (glyph) {
        for (let row = 0; row < 5; row++) {
          const bits = glyph[row] ?? 0
          for (let col = 0; col < 3; col++) {
            if (bits & (4 >> col)) {
              block(x + col, top + row, x + col + 1, top + row + 1, color)
            }
          }
        }
        x += 4
      }
    }
    return Math.max(0, x - left - 1)
  }

  /**
   * Bayer-dithered glowing area fill under a curve, plus 1/8th-cell anti-aliased edge registration.
   */
  const curve = (
    left: number,
    top: number,
    width: number,
    height: number,
    seriesHeights: Float32Array,
    color: number,
    fill: number,
    highlightHex: number,
    fade = 0,
  ) => {
    const bottom = top + height
    const bright = mixHex(color, highlightHex, 0.42)
    for (let x = 0; x < width; x++) {
      const rawLine = seriesHeights[x] ?? bottom
      const line = Math.max(top, Math.min(bottom - 0.25, rawLine))
      const share = fade > 0 && x < fade ? x / fade : 1
      const lineRow = Math.min(down - 1, Math.max(0, Math.floor(line)))
      const above = (pixels[lineRow * across + left + x] ?? 0) & MASK_RGB
      for (let y = Math.floor(line); y < bottom; y++) {
        const under = y + 0.5 - line
        if (under > 0) {
          const depth = under / Math.max(1, bottom - line)
          const alpha = fill * (1 - depth) ** 1.65 + 0.68 * Math.exp(-under / 1.35)
          dot(left + x, y, color, Math.min(0.96, alpha) * share)
        }
      }
      if (edgeCount < edgeX.length) {
        edgeX[edgeCount] = left + x
        edgeY[edgeCount] = line
        edgeColor[edgeCount] = mixHex(above, bright, share)
        edgeAbove[edgeCount] = above
        edgeCount += 1
      }
    }
  }

  /**
   * Shader-illuminated silicon core die map: each CPU core is a luminous tile on a dark wafer
   * substrate with animated heat shimmer and interactive mouse hover.
   */
  const drawThermalDie = (
    rect: Rect,
    cores: readonly number[],
    timeSec: number,
    pointerX: number,
    pointerY: number,
    palette: Palette,
  ): { readonly hoveredCore: number; readonly hoveredUsage: number } => {
    const count = cores.length
    if (count === 0 || rect.columns < 12 || rect.rows < 5) {
      return { hoveredCore: -1, hoveredUsage: 0 }
    }

    const padX = 2
    const topPx = (rect.y + 3) * 2
    const bottomPx = (rect.y + rect.rows - 2) * 2
    const leftPx = rect.x + padX
    const rightPx = rect.x + rect.columns - padX
    const availW = rightPx - leftPx
    const availH = bottomPx - topPx
    if (availW < 8 || availH < 4) {
      return { hoveredCore: -1, hoveredUsage: 0 }
    }

    // Choose grid dimensions that keep core tiles visually square-ish on the silicon die.
    let gridCols = Math.ceil(Math.sqrt(count * (availW / Math.max(1, availH))))
    gridCols = clamp(gridCols, 2, Math.min(count, Math.max(2, Math.floor(availW / 3))))
    const gridRows = Math.ceil(count / gridCols)

    const gapX = availW >= gridCols * 5 ? 1 : 1
    const gapY = availH >= gridRows * 4 ? 1 : 1
    const tileW = Math.max(2, Math.floor((availW - gapX * (gridCols - 1)) / gridCols))
    const tileH = Math.max(2, Math.floor((availH - gapY * (gridRows - 1)) / gridRows))

    const totalW = gridCols * tileW + (gridCols - 1) * gapX
    const totalH = gridRows * tileH + (gridRows - 1) * gapY
    const originX = leftPx + Math.floor((availW - totalW) / 2)
    const originY = topPx + Math.floor((availH - totalH) / 2)

    const dieClip: PixelClip = {
      left: rect.x + 1,
      top: (rect.y + 2) * 2,
      right: rect.x + rect.columns - 1,
      bottom: (rect.y + rect.rows - 1) * 2,
    }

    // Subtle wafer substrate bed underneath the core tiles.
    block(
      originX - 1,
      originY - 1,
      originX + totalW + 1,
      originY + totalH + 1,
      mixHex(palette.panelHex, palette.bgHex, 0.55),
    )

    let hoveredCore = -1
    let hoveredUsage = 0

    // Pass 1: radiate ambient thermal glow from busy cores onto the wafer substrate.
    for (let i = 0; i < count; i++) {
      const usage = clamp(cores[i] ?? 0, 0, 1)
      if (usage < 0.25) {
        continue
      }
      const col = i % gridCols
      const row = Math.floor(i / gridCols)
      const cx = originX + col * (tileW + gapX) + tileW * 0.5
      const cy = originY + row * (tileH + gapY) + tileH * 0.5
      const pulse = 0.85 + 0.15 * Math.sin(timeSec * 3.2 + i * 0.9)
      glow(cx, cy, Math.max(tileW, tileH) * 1.45, thermalCoreHex(usage, palette), usage * 0.34 * pulse, dieClip)
    }

    // Pass 2: draw each core die tile with an internal plasma/thermal gradient shader.
    for (let i = 0; i < count; i++) {
      const usage = clamp(cores[i] ?? 0, 0, 1)
      const col = i % gridCols
      const row = Math.floor(i / gridCols)
      const tx = originX + col * (tileW + gapX)
      const ty = originY + row * (tileH + gapY)

      const isHovered =
        pointerX >= tx &&
        pointerX < tx + tileW &&
        pointerY * 2 >= ty - 1 &&
        pointerY * 2 < ty + tileH
      if (isHovered) {
        hoveredCore = i
        hoveredUsage = usage
      }

      const baseColor = thermalCoreHex(usage, palette)
      const hotCenter = mixHex(baseColor, palette.whiteHex, 0.25 + usage * 0.3)

      for (let py = 0; py < tileH; py++) {
        for (let px = 0; px < tileW; px++) {
          const u = tileW > 1 ? (px / (tileW - 1)) * 2 - 1 : 0
          const v = tileH > 1 ? (py / (tileH - 1)) * 2 - 1 : 0
          const dist = Math.hypot(u, v)
          // Smooth fixed-frequency thermal shimmer (amplitude scales with load, never jumps phase).
          const shimmer =
            (0.05 + usage * 0.06) * Math.sin(timeSec * 2.2 + i * 1.3 + u * 2.2 - v * 1.8)
          const centerWeight = clamp(1 - dist * 0.68 + shimmer, 0, 1)
          let pixelColor = mixHex(baseColor, hotCenter, centerWeight * (0.35 + usage * 0.65))
          if (isHovered) {
            pixelColor = mixHex(pixelColor, palette.whiteHex, 0.42)
          }
          dot(tx + px, ty + py, pixelColor, 0.999)
        }
      }
    }

    return { hoveredCore, hoveredUsage }
  }

  /**
   * Animated packet comet stream inside the Network KPI card: RX streams right in cyan,
   * TX streams left in violet; count and velocity scale with real throughput.
   */
  const drawPacketFlow = (
    rect: Rect,
    rxRate: number,
    txRate: number,
    deltaMs: number,
    palette: Palette,
  ) => {
    const left = rect.x + 2
    const width = rect.columns - 4
    const topPx = (rect.y + rect.rows - 1) * 2 - 1
    if (width < 8 || rect.rows < 5) {
      return
    }
    const dt = Math.min(0.1, Math.max(0.008, deltaMs / 1000))
    const rxActivity = clamp(Math.log10(1 + rxRate / 4096) / 4.5, 0.08, 1)
    const txActivity = clamp(Math.log10(1 + txRate / 4096) / 4.5, 0.06, 1)
    const activeCount = Math.max(4, Math.round(PARTICLE_COUNT * Math.max(rxActivity, txActivity)))

    for (let i = 0; i < activeCount; i++) {
      const p = particles[i]
      if (!p) {
        continue
      }
      const boost = p.isTx ? 0.4 + txActivity * 1.1 : 0.4 + rxActivity * 1.1
      p.at += p.speed * boost * dt
      if (p.at >= 1) {
        p.at -= 1
        p.lane = 0
      }
      const y = topPx + (p.isTx ? 1 : 0)
      const color = p.isTx ? palette.netTxHex : palette.netRxHex
      const dir = p.isTx ? -1 : 1
      const head = p.isTx
        ? left + width - 1 - Math.floor(p.at * width)
        : left + Math.floor(p.at * width)
      const tail = 2 + Math.floor(p.speed * 5)
      for (let back = 0; back <= tail; back++) {
        const px = head - dir * back
        if (px < left || px >= left + width) {
          continue
        }
        const a = back === 0 ? 1 : 0.55 * (1 - back / (tail + 1)) ** 2
        dot(px, y, back === 0 ? mixHex(color, palette.whiteHex, 0.45) : color, a)
      }
    }
  }

  /**
   * Full-screen reactive aurora/plasma telemetry shader (toggled with `w`).
   * Integrates phase continuously from `deltaMs` and takes smoothed telemetry values so CPU ticks
   * modulate flow and color smoothly with zero phase jitter.
   */
  const drawTelemetryWall = (
    rect: Rect,
    cpu: number,
    mem: number,
    netNorm: number,
    deltaMs: number,
    palette: Palette,
  ) => {
    const w = Math.max(1, rect.columns)
    const h = Math.max(1, rect.rows * 2)
    const dt = clamp(deltaMs / 1000, 0.004, 0.06)
    const smoothCpu = clamp(cpu, 0, 1)
    const smoothMem = clamp(mem, 0, 1)
    const smoothNet = clamp(netNorm, 0, 1)

    wallPhase += dt * (0.45 + smoothCpu * 0.85)
    const t = wallPhase

    const hotColor = thermalCoreHex(smoothCpu, palette)
    const coolColor = palette.netRxHex
    const deepColor = palette.violetHex
    const rippleFreq = 5.2 + smoothNet * 1.8
    const bandWidth = 0.17 + smoothMem * 0.14
    const centerX = 0.85 + 0.22 * Math.sin(t * 0.35)

    for (let py = 0; py < h; py++) {
      const v = py / h
      const rowOffset = (rect.y * 2 + py) * across + rect.x
      for (let px = 0; px < w; px++) {
        const u = px / h
        const wave =
          Math.sin(u * 3.4 + t * 0.8) +
          Math.sin(v * 3.8 - t * 0.65) +
          Math.sin((u + v) * 2.6 + t * 0.45) +
          0.75 * Math.sin(Math.hypot(u - centerX, v - 0.5) * rippleFreq - t * 1.1)
        const norm = 0.5 + 0.5 * Math.sin(wave * 0.95)
        const crest = 0.52 + 0.18 * Math.sin(u * 2.1 + t * 0.65)
        const ribbon = Math.exp(-(((v - crest) / bandWidth) ** 2))
        let color = mixHex(palette.bgHex, deepColor, norm * 0.38)
        color = mixHex(color, coolColor, (1 - norm) * ribbon * 0.58)
        color = mixHex(color, hotColor, clamp(ribbon * (0.3 + smoothCpu * 0.65) * norm, 0, 1))
        pixels[rowOffset + px] = SMOOTH | color
      }
    }
  }

  const mark = (frame: Frame, x: number, row: number, glyph: number, color: number) => {
    if (x < 0 || row < 0 || x >= across || row * 2 >= down) {
      return
    }
    const under = (pixels[row * 2 * across + x] ?? 0) & MASK_RGB
    setCell(frame.cells, x, row, glyph, frame.styles.rgb(color & MASK_RGB, under))
  }

  const flush = (frame: Frame, rect: Rect) => {
    const endRow = Math.min(rect.y + rect.rows, down >> 1)
    const endCol = Math.min(rect.x + rect.columns, across)
    for (let row = Math.max(0, rect.y); row < endRow; row++) {
      const rowTop = row * 2 * across
      const rowBot = rowTop + across
      for (let column = Math.max(0, rect.x); column < endCol; column++) {
        const upper = pixels[rowTop + column] ?? 0
        const lower = pixels[rowBot + column] ?? 0
        const cell = ((row & 1) << 3) | (column & 3)
        const style = frame.styles.rgb(
          upper & MASK_RGB,
          lower & MASK_RGB,
          upper & SMOOTH ? ((BAYER[cell] ?? 0) + 0.5) / 16 : 0.5,
          lower & SMOOTH ? ((BAYER[cell + 4] ?? 0) + 0.5) / 16 : 0.5,
        )
        setCell(frame.cells, column, row, UPPER, style)
      }
    }
  }

  /** Renders 1/8th-cell anti-aliased ridge glyphs over the flushed pixel curves. */
  const flushEdges = (frame: Frame) => {
    for (let i = 0; i < edgeCount; i++) {
      const x = edgeX[i] ?? 0
      const y = (edgeY[i] ?? 0) / 2
      const cell = Math.floor(y)
      const filled = Math.round((1 - (y - cell)) * 8)
      if (filled <= 0) {
        continue
      }
      if (cell < 0 || cell >= frame.rect.rows || x < 0 || x >= frame.rect.columns) {
        continue
      }
      const style = frame.styles.rgb(edgeColor[i] ?? 0, edgeAbove[i] ?? 0)
      setCell(frame.cells, x, cell, UPPER + filled, style)
    }
  }

  return {
    resize,
    dot,
    block,
    card,
    glow,
    hBar,
    segmentedBar,
    digits,
    curve,
    drawThermalDie,
    drawPacketFlow,
    drawTelemetryWall,
    mark,
    flush,
    flushEdges,
  }
}
