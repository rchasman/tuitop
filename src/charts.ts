import { type Color, type Frame, type Rect, setCell } from "tui"
import { clamp } from "./format.ts"
import { gradientLoadHex, type Palette } from "./themes.ts"

const BRAILLE_BASE = 0x2800
// Dot bitmask by sub-row (0..3) and sub-col (0..1).
const DOTS: readonly (readonly [number, number])[] = [
  [0x01, 0x08],
  [0x02, 0x10],
  [0x04, 0x20],
  [0x40, 0x80],
]

const FULL_BLOCK = 0x2588
const TRACK_SHADE = 0x2591
const GRID_DOT = 0x00b7

/**
 * Draws a btop-style filled braille area graph while keeping the panel background color intact.
 * Each terminal cell holds 2x4 sub-pixels; color follows a vertical gradient from low to high.
 */
export function drawBrailleAreaGraph(
  frame: Frame,
  rect: Rect,
  values: readonly number[],
  palette: Palette,
  options?: {
    readonly min?: number
    readonly max?: number
    readonly solidColorHex?: number
    readonly showGrid?: boolean
  },
): void {
  if (rect.columns <= 0 || rect.rows <= 0) {
    return
  }

  const min = options?.min ?? 0
  const max = options?.max ?? 1
  const span = Math.max(1e-9, max - min)
  const pixelWidth = rect.columns * 2
  const pixelHeight = rect.rows * 4
  const bgHex = palette.panelHex
  const gridStyle = frame.styles.colors(palette.gridHex, bgHex)
  const showGrid = options?.showGrid ?? true

  // Align newest sample to the rightmost sub-pixel column.
  const count = Math.min(values.length, pixelWidth)
  const startPixelX = pixelWidth - count
  const startIndex = values.length - count

  // Precompute filled pixel heights per sub-column.
  const heights = new Int32Array(pixelWidth)
  for (let px = 0; px < count; px++) {
    const raw = values[startIndex + px] ?? 0
    const norm = clamp((raw - min) / span, 0, 1)
    heights[startPixelX + px] = Math.round(norm * pixelHeight)
  }

  const midRow = Math.floor(rect.rows / 2)

  for (let row = 0; row < rect.rows; row++) {
    const y = rect.y + row
    // Row's vertical elevation ratio (0 at bottom, 1 at top) for gradient coloring.
    const rowElevation = rect.rows > 1 ? 1 - row / (rect.rows - 1) : 0.5
    const fgHex =
      options?.solidColorHex !== undefined
        ? options.solidColorHex
        : gradientLoadHex(rowElevation, palette)
    const cellStyle = frame.styles.colors(fgHex, bgHex)

    for (let col = 0; col < rect.columns; col++) {
      const x = rect.x + col
      const leftH = heights[col * 2] ?? 0
      const rightH = heights[col * 2 + 1] ?? 0

      let mask = 0
      for (let subRow = 0; subRow < 4; subRow++) {
        // Distance from the bottom of the graph (1..pixelHeight).
        const fromBottom = pixelHeight - (row * 4 + subRow)
        const pair = DOTS[subRow]
        if (!pair) {
          continue
        }
        if (leftH >= fromBottom) {
          mask |= pair[0]
        }
        if (rightH >= fromBottom) {
          mask |= pair[1]
        }
      }

      if (mask !== 0) {
        setCell(frame.cells, x, y, BRAILLE_BASE + mask, cellStyle)
      } else if (showGrid && row === midRow && col % 2 === 0) {
        setCell(frame.cells, x, y, GRID_DOT, gridStyle)
      }
    }
  }
}

/**
 * Draws a mirrored btop-style dual network graph: RX rises above the center line, TX falls below it.
 */
export function drawDualNetGraph(
  frame: Frame,
  rect: Rect,
  rxValues: readonly number[],
  txValues: readonly number[],
  palette: Palette,
): void {
  if (rect.columns <= 0 || rect.rows < 2) {
    return
  }

  const topRows = Math.ceil(rect.rows / 2)
  const bottomRows = rect.rows - topRows
  const topRect: Rect = { x: rect.x, y: rect.y, columns: rect.columns, rows: topRows }
  const bottomRect: Rect = { x: rect.x, y: rect.y + topRows, columns: rect.columns, rows: bottomRows }

  const maxRx = rxValues.reduce((m, v) => (v > m ? v : m), 1024)
  const maxTx = txValues.reduce((m, v) => (v > m ? v : m), 1024)
  const sharedMax = Math.max(maxRx, maxTx, 4096)

  drawBrailleAreaGraph(frame, topRect, rxValues, palette, {
    min: 0,
    max: sharedMax,
    solidColorHex: palette.netRxHex,
    showGrid: false,
  })

  // Draw TX inverted downward from the top of bottomRect.
  if (bottomRect.rows <= 0) {
    return
  }
  const pixelWidth = bottomRect.columns * 2
  const pixelHeight = bottomRect.rows * 4
  const count = Math.min(txValues.length, pixelWidth)
  const startPixelX = pixelWidth - count
  const startIndex = txValues.length - count
  const heights = new Int32Array(pixelWidth)

  for (let px = 0; px < count; px++) {
    const norm = clamp((txValues[startIndex + px] ?? 0) / sharedMax, 0, 1)
    heights[startPixelX + px] = Math.round(norm * pixelHeight)
  }

  const txStyle = frame.styles.colors(palette.netTxHex, palette.panelHex)
  for (let row = 0; row < bottomRect.rows; row++) {
    const y = bottomRect.y + row
    for (let col = 0; col < bottomRect.columns; col++) {
      const leftH = heights[col * 2] ?? 0
      const rightH = heights[col * 2 + 1] ?? 0
      let mask = 0
      for (let subRow = 0; subRow < 4; subRow++) {
        const fromTop = row * 4 + subRow + 1
        const pair = DOTS[subRow]
        if (!pair) {
          continue
        }
        if (leftH >= fromTop) {
          mask |= pair[0]
        }
        if (rightH >= fromTop) {
          mask |= pair[1]
        }
      }
      if (mask !== 0) {
        setCell(frame.cells, bottomRect.x + col, y, BRAILLE_BASE + mask, txStyle)
      }
    }
  }
}

export interface BarSegment {
  readonly share: number
  readonly fg: Color
}

/**
 * Draws a single-row segmented bar (used for Memory breakdown: App / Wired / Compressed / Cached).
 */
export function drawSegmentedBar(
  frame: Frame,
  rect: Rect,
  segments: readonly BarSegment[],
  panelBg: Color,
  trackFg: Color,
): void {
  if (rect.columns <= 0 || rect.rows <= 0) {
    return
  }
  const trackStyle = frame.styles.style({ fg: trackFg, bg: panelBg })
  const y = rect.y

  let cursor = 0
  for (let s = 0; s < segments.length; s++) {
    const seg = segments[s]
    if (!seg || seg.share <= 0) {
      continue
    }
    const width = Math.max(0, Math.round(clamp(seg.share, 0, 1) * rect.columns))
    const style = frame.styles.style({ fg: seg.fg, bg: panelBg })
    const end = Math.min(rect.columns, cursor + width)
    for (let col = cursor; col < end; col++) {
      setCell(frame.cells, rect.x + col, y, FULL_BLOCK, style)
    }
    cursor = end
    if (cursor >= rect.columns) {
      break
    }
  }

  for (let col = cursor; col < rect.columns; col++) {
    setCell(frame.cells, rect.x + col, y, TRACK_SHADE, trackStyle)
  }
}
