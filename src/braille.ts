import { type Canvas, createCanvas, type Frame, type Rect, setCell, text, widthOf } from "tui"
import { clamp } from "./format.ts"
import { mixHex, type Palette, thermalCoreHex } from "./themes.ts"

const BRAILLE_BASE = 0x2800
// Bitmask for each dot in a 2x4 braille cell, by row (0..3) then column (0..1).
const DOTS: readonly number[] = [0x01, 0x08, 0x02, 0x10, 0x04, 0x20, 0x40, 0x80]
const EMPTY = -1

/**
 * Flushes a braille Canvas onto `frame` while preserving `bgHex` so there are zero transparent
 * background holes on painted obsidian cards or dark walls.
 */
function flushBraille(frame: Frame, rect: Rect, canvas: Canvas, bgHex: number): void {
  const pixels = canvas.pixels()
  const width = canvas.width
  const cols = Math.min(rect.columns, width >> 1)
  const rows = Math.min(rect.rows, canvas.height >> 2)
  const styles = frame.styles

  for (let row = 0; row < rows; row++) {
    const y = rect.y + row
    for (let col = 0; col < cols; col++) {
      let mask = 0
      let color = EMPTY
      for (let dot = 0; dot < 8; dot++) {
        const px = pixels[(row * 4 + (dot >> 1)) * width + col * 2 + (dot & 1)] ?? EMPTY
        if (px !== EMPTY) {
          mask |= DOTS[dot] ?? 0
          if (color === EMPTY) {
            color = px
          }
        }
      }
      if (mask !== 0) {
        setCell(frame.cells, rect.x + col, y, BRAILLE_BASE + mask, styles.colors(color, bgHex))
      }
    }
  }
}

/** Smoothly samples a per-core usage array at normalized position u in [0, 1] using cosine interp. */
function sampleCoreProfile(cores: readonly number[], u: number, sliceIdx: number, timeSec: number): number {
  const len = cores.length
  if (len === 0) {
    return 0
  }
  // Taper softly to zero at the left/right edges so ridges look like topographic mountains.
  const edgeTaper = Math.sin(clamp(u, 0, 1) * Math.PI) ** 0.45
  if (len === 1) {
    return clamp((cores[0] ?? 0) * edgeTaper, 0, 1)
  }
  const scaled = clamp(u, 0, 1) * (len - 1)
  const idx = Math.floor(scaled)
  const frac = scaled - idx
  const smooth = 0.5 - 0.5 * Math.cos(frac * Math.PI)
  const a = cores[idx] ?? 0
  const b = cores[Math.min(len - 1, idx + 1)] ?? a
  const base = a + (b - a) * smooth
  // Subtle micro-texture only where cores have active load.
  const ripple = 0.035 * Math.sin(u * 26 + sliceIdx * 1.1 + timeSec * 1.4) * (0.3 + base)
  return clamp((base + ripple) * edgeTaper, 0, 1)
}

export interface BrailleRenderer {
  readonly drawRidgeline: (
    frame: Frame,
    rect: Rect,
    coreHistory: readonly (readonly number[])[],
    timeSec: number,
    bgHex: number,
    palette: Palette,
    maxRidges?: number,
  ) => void
  readonly drawPolarRadar: (
    frame: Frame,
    rect: Rect,
    axes: readonly { readonly label: string; readonly value: number }[],
    timeSec: number,
    bgHex: number,
    palette: Palette,
  ) => void
}

export function createBrailleRenderer(): BrailleRenderer {
  const ridgeCanvas = createCanvas("braille")
  const radarCanvas = createCanvas("braille")
  let horizon = new Float64Array(1)

  const drawRidgeline = (
    frame: Frame,
    rect: Rect,
    coreHistory: readonly (readonly number[])[],
    timeSec: number,
    bgHex: number,
    palette: Palette,
    maxRidges = 22,
  ): void => {
    if (rect.columns < 12 || rect.rows < 4 || coreHistory.length === 0) {
      return
    }
    ridgeCanvas.resize(rect.columns, rect.rows)
    const width = ridgeCanvas.width
    const height = ridgeCanvas.height
    if (horizon.length !== width) {
      horizon = new Float64Array(width)
    }
    horizon.fill(height)

    const ridgeCount = Math.min(maxRidges, Math.max(6, Math.floor(rect.rows * 1.15)))
    const front = height - 2
    const back = Math.max(2, Math.floor(height * 0.14))
    // Gentle continuous drift phase so the mountain range breathes smoothly at 30fps.
    const drift = (timeSec * 0.35) % 1
    const newestIdx = coreHistory.length - 1

    for (let r = 0; r < ridgeCount; r++) {
      const depth = clamp((r + drift * 0.35) / Math.max(1, ridgeCount - 1), 0, 1)
      const far = (1 - 1 / (1 + 0.65 * depth)) / (1 - 1 / 1.65)
      const base = front - (front - back) * far
      const perspective = 1 / (1 + 0.62 * depth)
      const half = width * 0.48 * perspective
      const left = Math.max(0, Math.ceil(width / 2 - half))
      const right = Math.min(width - 1, Math.floor(width / 2 + half))

      const histIdx = Math.max(0, newestIdx - r)
      const slice = coreHistory[histIdx] ?? coreHistory[0] ?? []
      const arrive = clamp((r + 0.6) / 1.4, 0, 1)
      const leave = clamp((1 - depth) * 7, 0, 1)
      const peakScale = height * 0.44 * perspective * arrive * leave
      const depthFade = 1 - 0.78 * depth ** 0.85

      let lastY = -1
      for (let x = left; x <= right; x++) {
        const u = (x - left) / Math.max(1, right - left)
        const val = sampleCoreProfile(slice, u, histIdx, timeSec)
        const y = Math.round(base - val * peakScale)
        const limit = horizon[x] ?? height

        const peakColor = val >= 0.52 ? thermalCoreHex(val, palette) : mixHex(palette.cyanHex, palette.whiteHex, 0.55)
        const shadedColor = mixHex(bgHex, peakColor, clamp(depthFade + val * 0.18, 0.16, 1))

        const from = lastY < 0 ? y : Math.min(y, lastY + (y > lastY ? 1 : -1))
        const to = lastY < 0 ? y : Math.max(y, lastY + (y > lastY ? 1 : -1))
        for (let py = from; py <= to; py++) {
          if (py >= 0 && py < limit) {
            ridgeCanvas.set(x, py, shadedColor)
          }
        }
        if (y < limit) {
          horizon[x] = y
        }
        lastY = y
      }
    }

    flushBraille(frame, rect, ridgeCanvas, bgHex)
  }

  const drawPolarRadar = (
    frame: Frame,
    rect: Rect,
    axes: readonly { readonly label: string; readonly value: number }[],
    timeSec: number,
    bgHex: number,
    palette: Palette,
  ): void => {
    if (rect.columns < 16 || rect.rows < 5 || axes.length < 3) {
      return
    }
    radarCanvas.resize(rect.columns, rect.rows)
    const width = radarCanvas.width
    const height = radarCanvas.height
    const cx = width * 0.5
    const cy = height * 0.5
    // Leave margin around the circle for the 6 axis labels.
    const radius = Math.max(6, Math.min(width * 0.44 - 6, height * 0.46 - 2))

    const ringColor = mixHex(bgHex, palette.mutedHex, 0.38)
    const spokeColor = mixHex(bgHex, palette.faintHex, 0.45)

    // 1. Concentric dashed circular rings at 33%, 66%, 100%.
    const rings = [0.33, 0.66, 1.0]
    for (let ri = 0; ri < rings.length; ri++) {
      const r = radius * (rings[ri] ?? 1)
      const steps = Math.max(36, Math.round(r * 5))
      for (let s = 0; s < steps; s++) {
        if (ri < 2 && s % 2 === 1) {
          continue
        }
        const a = (s / steps) * Math.PI * 2
        radarCanvas.set(cx + Math.cos(a) * r, cy + Math.sin(a) * r, ringColor)
      }
    }

    // 2. Subtle rotating radar sweep beam.
    const sweepAngle = (timeSec * 0.9) % (Math.PI * 2)
    for (let trail = 0; trail < 5; trail++) {
      const a = sweepAngle - trail * 0.07
      const c = mixHex(bgHex, palette.cyanHex, (1 - trail / 5) * 0.42)
      radarCanvas.line(cx, cy, cx + Math.cos(a) * radius * 0.96, cy + Math.sin(a) * radius * 0.96, c)
    }

    // 3. Radial spokes and live data polygon vertices.
    const count = axes.length
    const vx: number[] = []
    const vy: number[] = []
    let maxVal = 0

    for (let i = 0; i < count; i++) {
      const angle = -Math.PI / 2 + (i / count) * Math.PI * 2
      const val = clamp(axes[i]?.value ?? 0, 0.06, 1)
      if (val > maxVal) {
        maxVal = val
      }
      const ex = cx + Math.cos(angle) * radius
      const ey = cy + Math.sin(angle) * radius
      radarCanvas.line(cx, cy, ex, ey, spokeColor)
      vx.push(cx + Math.cos(angle) * (radius * val))
      vy.push(cy + Math.sin(angle) * (radius * val))
    }

    // 4. Inner concentric echo + crisp live telemetry polygon outline.
    const polyColor = thermalCoreHex(maxVal * 0.85, palette)
    const echoColor = mixHex(bgHex, polyColor, 0.48)
    for (let i = 0; i < count; i++) {
      const next = (i + 1) % count
      const x0 = vx[i] ?? cx
      const y0 = vy[i] ?? cy
      const x1 = vx[next] ?? cx
      const y1 = vy[next] ?? cy
      radarCanvas.line(
        cx + (x0 - cx) * 0.68,
        cy + (y0 - cy) * 0.68,
        cx + (x1 - cx) * 0.68,
        cy + (y1 - cy) * 0.68,
        echoColor,
      )
      radarCanvas.line(x0, y0, x1, y1, polyColor)
      radarCanvas.circle(x0, y0, 1.3, mixHex(polyColor, palette.whiteHex, 0.5))
    }

    flushBraille(frame, rect, radarCanvas, bgHex)

    // 5. Crisp axis labels around the perimeter.
    for (let i = 0; i < count; i++) {
      const item = axes[i]
      if (!item) {
        continue
      }
      const angle = -Math.PI / 2 + (i / count) * Math.PI * 2
      const lx = Math.round(rect.x + (cx + Math.cos(angle) * (radius + 5)) / 2 - widthOf(item.label) / 2)
      const ly = Math.round(rect.y + (cy + Math.sin(angle) * (radius + 3)) / 4)
      const clampedX = clamp(lx, rect.x, rect.x + rect.columns - widthOf(item.label))
      const clampedY = clamp(ly, rect.y, rect.y + rect.rows - 1)
      const fg = item.value >= 0.75 ? palette.high : palette.muted
      const labelFg = item.value >= 0.5 && item.value < 0.75 ? palette.mid : fg
      text(frame, clampedX, clampedY, item.label, { fg: labelFg, bg: palette.panel, bold: item.value >= 0.5 }, rect)
    }
  }

  return { drawRidgeline, drawPolarRadar }
}
