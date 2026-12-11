import {
  center,
  type Color,
  createTransition,
  Dialog,
  drawBox,
  type Frame,
  Input,
  inset,
  type Key,
  mergeStyles,
  paint,
  type Rect,
  setCell,
  split,
  type StyleInput,
  Table,
  type TableColumn,
  type TableRow,
  text,
  type Transition,
  truncate,
  widthOf,
  wrap,
} from "tui"
import {
  type AudioFrame,
  type AudioTapClient,
  createAudioVisualRenderer,
  createSilentAudioFrame,
} from "./audio.ts"
import { createBrailleRenderer } from "./braille.ts"
import {
  clamp,
  formatBytes,
  formatBytesCompact,
  formatInterval,
  formatPercent,
  formatRate,
  formatUptime,
  padLeft,
} from "./format.ts"
import {
  createBrailleOverlay,
  drawHexSiliconDie,
  drawIsoStageCallouts,
  drawIsoSystemStage,
  type IsoStageLabels,
} from "./iso-system.ts"
import { createPixelSurface, type PixelClip, type PixelSurface } from "./pixel.ts"
import { findSelectedProcess, processRowId, selectVisibleProcesses } from "./state.ts"
import { getPalette, loadColor, loadHex, mixHex, type Palette, thermalCoreHex } from "./themes.ts"
import type { AppState, ChartMode, ProcessInfo, SignalChoice, SortKey } from "./types.ts"

export interface ViewCallbacks {
  readonly onHighlightProcess: (rowId: string) => void
  readonly onOpenDetail: (rowId: string) => void
  readonly onFilterChange: (value: string) => void
  readonly onFilterSubmit: () => void
  readonly onCloseModal: () => void
  readonly onModalKey: (key: Key, frame: Frame) => boolean
}

const EMPTY_RECT: Rect = { x: 0, y: 0, columns: 0, rows: 0 }

function split2(
  rect: Rect,
  direction: "rows" | "columns",
  s0: number,
  s1: number,
  gap = 0,
): readonly [Rect, Rect] {
  const sizes: number[] = [s0, s1]
  const parts = split(rect, direction, sizes, gap)
  return [parts[0] ?? EMPTY_RECT, parts[1] ?? EMPTY_RECT]
}

function split3(
  rect: Rect,
  direction: "rows" | "columns",
  s0: number,
  s1: number,
  s2: number,
  gap = 0,
): readonly [Rect, Rect, Rect] {
  const sizes: number[] = [s0, s1, s2]
  const parts = split(rect, direction, sizes, gap)
  return [parts[0] ?? EMPTY_RECT, parts[1] ?? EMPTY_RECT, parts[2] ?? EMPTY_RECT]
}

function split4(
  rect: Rect,
  direction: "rows" | "columns",
  s0: number,
  s1: number,
  s2: number,
  s3: number,
  gap = 0,
): readonly [Rect, Rect, Rect, Rect] {
  const sizes: number[] = [s0, s1, s2, s3]
  const parts = split(rect, direction, sizes, gap)
  return [
    parts[0] ?? EMPTY_RECT,
    parts[1] ?? EMPTY_RECT,
    parts[2] ?? EMPTY_RECT,
    parts[3] ?? EMPTY_RECT,
  ]
}

function bgStyle(palette: Palette, style: StyleInput): StyleInput {
  return mergeStyles(palette.surfaceBg, style)
}

function panelStyle(palette: Palette, style: StyleInput): StyleInput {
  return mergeStyles(palette.surfacePanel, style)
}

function raisedStyle(palette: Palette, style: StyleInput): StyleInput {
  return mergeStyles(palette.surfaceRaised, style)
}

function overlayStyle(palette: Palette, style: StyleInput): StyleInput {
  return mergeStyles(palette.surfaceOverlay, style)
}

function drawRightText(
  frame: Frame,
  rect: Rect,
  y: number,
  value: string,
  style: StyleInput,
  minX = rect.x,
): void {
  const avail = rect.x + rect.columns - minX
  if (avail <= 0) {
    return
  }
  const clipped = truncate(value, avail)
  const w = widthOf(clipped)
  const x = Math.max(minX, rect.x + rect.columns - w)
  text(frame, x, y, clipped, style)
}

/** Linearly samples a history series `back` steps from its newest value. */
function sampleHistory(values: readonly number[], back: number): number {
  const len = values.length
  if (len === 0) {
    return 0
  }
  const pos = clamp(len - 1 - back, 0, len - 1)
  const idx = Math.floor(pos)
  const from = values[idx] ?? 0
  const to = values[Math.min(len - 1, idx + 1)] ?? from
  return from + (to - from) * (pos - idx)
}

/** Builds a compact 5-cell visual heat bar for inline process CPU load. */
function cpuHeatBar(cpuPct: number): string {
  const blocks = [" ", "▏", "▎", "▍", "▌", "▋", "▊", "▉", "█"]
  const norm = clamp(cpuPct / 100, 0, 1)
  const eighths = Math.round(norm * 5 * 8)
  let out = ""
  for (let i = 0; i < 5; i++) {
    const rem = clamp(eighths - i * 8, 0, 8)
    out += blocks[rem] ?? " "
  }
  return out
}

function formatCompactKpiRate(bytesPerSec: number): { readonly num: string; readonly unit: string } {
  const safe = Math.max(0, Number.isFinite(bytesPerSec) ? bytesPerSec : 0)
  if (safe >= 1024 * 1024 * 1024) {
    return { num: `${(safe / (1024 * 1024 * 1024)).toFixed(1)}G`, unit: "GB/s" }
  }
  if (safe >= 1024 * 1024) {
    return { num: `${(safe / (1024 * 1024)).toFixed(1)}M`, unit: "MB/s" }
  }
  if (safe >= 1024) {
    return { num: `${(safe / 1024).toFixed(0)}K`, unit: "KB/s" }
  }
  return { num: `${Math.round(safe)}B`, unit: "B/s" }
}

function headerStatusBadge(
  state: AppState,
  palette: Palette,
): { readonly label: string; readonly bg: Color; readonly fg: Color } {
  if (state.paused) {
    return { label: " PAUSED ", bg: palette.mid, fg: palette.bg }
  }
  if (state.demoMode) {
    return { label: ` DEMO ${formatInterval(state.intervalMs)} `, bg: palette.accent, fg: palette.bg }
  }
  return { label: ` LIVE ${formatInterval(state.intervalMs)} `, bg: palette.low, fg: palette.bg }
}

function statusColor(kind: AppState["statusKind"], palette: Palette): Color {
  if (kind === "error") {
    return palette.high
  }
  if (kind === "success") {
    return palette.low
  }
  return palette.accent
}

function chartModeLabel(mode: ChartMode): string {
  if (mode === "iso") {
    return "System Topology"
  }
  if (mode === "audio") {
    return "Live Audio"
  }
  if (mode === "net") {
    return "Network I/O"
  }
  if (mode === "mem") {
    return "Memory Pressure"
  }
  if (mode === "ridge") {
    return "CPU Ridgeline"
  }
  return "CPU Telemetry"
}

function footerHints(state: AppState): readonly (readonly [string, string])[] {
  if (state.wallMode) {
    return [
      ["b", "aurora/ridge/audio"],
      ["a", "audio src"],
      ["w / Esc", "exit wall"],
      ["t", "theme"],
      ["q", "quit"],
    ]
  }
  if (state.filterActive) {
    return [
      ["Enter", "apply filter"],
      ["Esc", "clear/exit"],
    ]
  }
  if (!state.showProcesses) {
    return [
      ["1-6", "view"],
      ["d", "hex/radar"],
      ["v", "procs"],
      ["w", "wall"],
      ["a", "audio src"],
      ["spc", "pause"],
      ["t", "theme"],
      ["?", "help"],
      ["q", "quit"],
    ]
  }
  return [
    ["1-6", "view"],
    ["d", "hex/radar"],
    ["v", "hide procs"],
    ["w", "wall"],
    ["/", "filter"],
    ["s", "sort"],
    ["g", "group"],
    ["↵", "info"],
    ["k", "signal"],
    ["t", "theme"],
    ["?", "help"],
    ["q", "quit"],
  ]
}

function footerStatusText(state: AppState): string {
  if (state.statusMessage.length > 0) {
    return state.statusMessage
  }
  if (!state.showProcesses && state.snapshot.processes.length > 0) {
    const hottest = state.snapshot.processes.reduce<ProcessInfo | null>(
      (best, cur) => (!best || cur.cpu > best.cpu ? cur : best),
      null,
    )
    if (hottest) {
      return `top: ${hottest.name} ${hottest.cpu.toFixed(1)}%`
    }
  }
  return ""
}

function chartAccentHex(mode: ChartMode, palette: Palette): number {
  if (mode === "net") {
    return palette.netRxHex
  }
  if (mode === "mem") {
    return palette.memAppHex
  }
  if (mode === "audio") {
    return palette.violetHex
  }
  if (mode === "ridge") {
    return palette.cyanHex
  }
  return palette.accentHex
}

function sortBadge(key: SortKey, dir: "asc" | "desc"): string {
  return `${key.toUpperCase()} ${dir === "desc" ? "▼" : "▲"}`
}

function headerLabel(label: string, key: SortKey, activeKey: SortKey, dir: "asc" | "desc"): string {
  if (key !== activeKey) {
    return label
  }
  return `${label}${dir === "desc" ? "▼" : "▲"}`
}

function processCountLabel(state: AppState, visibleCount: number): string {
  if (state.groupByApp) {
    return `${visibleCount} apps`
  }
  if (state.filter.trim().length > 0) {
    return `${visibleCount}/${state.snapshot.totalProcessCount}`
  }
  return `${state.snapshot.totalProcessCount}`
}

function trailingProcessWidth(groupByApp: boolean, wide: boolean, gap: number): number {
  if (groupByApp) {
    return 6 + gap + 6 + gap + 6
  }
  if (wide) {
    return 6 + gap + 6 + gap + 6 + gap + 10
  }
  return 6 + gap + 6
}

function buildProcessColumns(state: AppState, wide: boolean): readonly TableColumn[] {
  if (state.groupByApp) {
    return [
      { label: "CNT", width: 4, align: "right" },
      { label: headerLabel("APPLICATION", "name", state.sortKey, state.sortDir) },
      { label: "HEAT", width: 5 },
      { label: headerLabel("CPU%", "cpu", state.sortKey, state.sortDir), width: 6, align: "right" },
      { label: headerLabel("MEM%", "mem", state.sortKey, state.sortDir), width: 6, align: "right" },
      { label: "RSS", width: 6, align: "right" },
    ]
  }
  if (wide) {
    return [
      { label: headerLabel("PID", "pid", state.sortKey, state.sortDir), width: 6, align: "right" },
      { label: headerLabel("NAME", "name", state.sortKey, state.sortDir) },
      { label: "USER", width: 9 },
      { label: "HEAT", width: 5 },
      { label: headerLabel("CPU%", "cpu", state.sortKey, state.sortDir), width: 6, align: "right" },
      { label: headerLabel("MEM%", "mem", state.sortKey, state.sortDir), width: 6, align: "right" },
      { label: "RSS", width: 6, align: "right" },
      { label: headerLabel("TIME", "time", state.sortKey, state.sortDir), width: 10, align: "right" },
    ]
  }
  return [
    { label: headerLabel("PID", "pid", state.sortKey, state.sortDir), width: 6, align: "right" },
    { label: headerLabel("NAME", "name", state.sortKey, state.sortDir) },
    { label: "HEAT", width: 5 },
    { label: headerLabel("CPU%", "cpu", state.sortKey, state.sortDir), width: 6, align: "right" },
    { label: "RSS", width: 6, align: "right" },
  ]
}

interface PlotMeta {
  left: number
  top: number
  width: number
  height: number
  peak: number
  hoverAt: number
  edgeY: number
  hoverPrimaryY: number
  hoverSecondaryY: number
  tipX: number
  tipY: number
  primaryValues: readonly number[]
  secondaryValues: readonly number[]
  primaryLabel: string
  secondaryLabel: string
  primaryColor: Color
  secondaryColor: Color
  primaryHex: number
  secondaryHex: number
  formatVal: (v: number) => string
}

export interface ViewRenderer {
  readonly render: (frame: Frame, state: AppState, callbacks: ViewCallbacks) => void
}

export function createViewRenderer(audioClient?: AudioTapClient): ViewRenderer {
  const surface: PixelSurface = createPixelSurface()
  const overlay = createBrailleOverlay()
  const braille = createBrailleRenderer()
  const audioVis = createAudioVisualRenderer()
  const curveHeights = new Float32Array(1024)
  let isoPhase = 0
  let isoLabels: IsoStageLabels | null = null
  let currentAudio: AudioFrame = createSilentAudioFrame()

  // Smooth spring/easing transitions for hero KPIs, ambient wall shader, and per-core thermal tiles.
  const cpuShown = createTransition(0, { duration: 420 })
  const memShown = createTransition(0, { duration: 420 })
  const rxShown = createTransition(0, { duration: 420 })
  const loadShown = createTransition(0, { duration: 420 })
  const netPeakScale = createTransition(64 * 1024, { duration: 550 })
  const wallCpuSmooth = createTransition(0.2, { duration: 1100 })
  const wallMemSmooth = createTransition(0.5, { duration: 1100 })
  const wallNetSmooth = createTransition(0.2, { duration: 1100 })
  let coreTransitions: Transition[] = []

  const plot: PlotMeta = {
    left: 0,
    top: 0,
    width: 0,
    height: 0,
    peak: 1,
    hoverAt: -1,
    edgeY: 0,
    hoverPrimaryY: 0,
    hoverSecondaryY: 0,
    tipX: 0,
    tipY: 0,
    primaryValues: [],
    secondaryValues: [],
    primaryLabel: "Total",
    secondaryLabel: "User",
    primaryColor: "#52a8ff",
    secondaryColor: "#0ac7b4",
    primaryHex: 0x52a8ff,
    secondaryHex: 0x0ac7b4,
    formatVal: (v) => formatPercent(v),
  }

  let dieHover = { hoveredCore: -1, hoveredUsage: 0 }

  function syncCoreTransitions(frame: Frame, cores: readonly { readonly usage: number }[]): number[] {
    if (coreTransitions.length !== cores.length) {
      coreTransitions = cores.map((c) => createTransition(c.usage, { duration: 450 }))
    }
    const smoothed: number[] = []
    for (let i = 0; i < cores.length; i++) {
      const tr = coreTransitions[i]
      const target = cores[i]?.usage ?? 0
      if (tr) {
        tr.to(target)
        smoothed.push(tr.update(frame))
      } else {
        smoothed.push(target)
      }
    }
    return smoothed
  }

  function drawHeader(frame: Frame, rect: Rect, state: AppState, palette: Palette): void {
    const snap = state.snapshot
    const pulse = 0.5 + 0.5 * Math.sin(frame.time / 450)
    const dotColor = state.paused ? palette.mid : pulse > 0.3 ? palette.low : palette.accent

    let x = rect.x + 2
    x = text(frame, x, rect.y, "● ", bgStyle(palette, { fg: dotColor, bold: true }))
    x = text(frame, x, rect.y, "tuitop", bgStyle(palette, { fg: palette.fg, bold: true })) + 2
    x = text(frame, x, rect.y, snap.hostname, bgStyle(palette, { fg: palette.accent, bold: true })) + 1

    const meta = `${snap.platform}/${snap.arch} · ${snap.cpu.model} (${snap.cpu.coreCount}c)`
    const badge = headerStatusBadge(state, palette)
    const rightMeta = `up ${formatUptime(snap.uptimeSeconds)}  load ${snap.cpu.load1.toFixed(2)} ${snap.cpu.load5.toFixed(2)} ${snap.cpu.load15.toFixed(2)}  `
    const themeTag = ` [${palette.name}]`

    const rightW = widthOf(rightMeta) + widthOf(badge.label) + widthOf(themeTag) + 2
    const availMeta = rect.x + rect.columns - x - rightW - 2
    if (availMeta > 10) {
      text(frame, x, rect.y, truncate(meta, availMeta), bgStyle(palette, { fg: palette.muted }))
    }

    let rx = rect.x + rect.columns - 2
    const themeW = widthOf(themeTag)
    if (rx - themeW > x) {
      rx -= themeW
      text(frame, rx, rect.y, themeTag, bgStyle(palette, { fg: palette.faint }))
    }
    const badgeW = widthOf(badge.label)
    if (rx - badgeW > x) {
      rx -= badgeW
      text(frame, rx, rect.y, badge.label, { bg: badge.bg, fg: badge.fg, bold: true })
    }
    const metaW = widthOf(rightMeta)
    if (rx - metaW > x) {
      rx -= metaW
      text(frame, rx, rect.y, rightMeta, bgStyle(palette, { fg: palette.muted }))
    }
  }

  function drawFooter(frame: Frame, rect: Rect, state: AppState, palette: Palette): void {
    const keyStyle = bgStyle(palette, { fg: palette.accent, bold: true })
    const labelStyle = bgStyle(palette, { fg: palette.faint })

    const hints = footerHints(state)

    const statusText = footerStatusText(state)
    const statusWidth = statusText.length > 0 ? widthOf(statusText) + 3 : 0
    const maxHintX = rect.x + rect.columns - statusWidth - 2

    let x = rect.x + 2
    for (let i = 0; i < hints.length; i++) {
      const pair = hints[i]
      if (!pair) {
        continue
      }
      const w = widthOf(pair[0]) + 1 + widthOf(pair[1]) + 2
      if (x + w > maxHintX) {
        break
      }
      x = text(frame, x, rect.y, pair[0], keyStyle)
      x = text(frame, x, rect.y, ` ${pair[1]}  `, labelStyle)
    }

    if (statusText.length > 0) {
      drawRightText(
        frame,
        { x: rect.x, y: rect.y, columns: rect.columns - 2, rows: 1 },
        rect.y,
        statusText,
        bgStyle(palette, { fg: statusColor(state.statusKind, palette) }),
      )
    }
  }

  function traceBrailleCurveEdge(
    left: number,
    top: number,
    width: number,
    height: number,
    seriesHeights: Float32Array,
    colorHex: number,
    palette: Palette,
    priority = 4,
  ): void {
    if (width < 2) {
      return
    }
    const bottom = top + height
    const edgeHex = mixHex(colorHex, palette.whiteHex, 0.45)
    let prevY = clamp(seriesHeights[0] ?? bottom, top, bottom - 0.25)
    for (let x = 1; x < width; x++) {
      const y = clamp(seriesHeights[x] ?? bottom, top, bottom - 0.25)
      overlay.lineFromPx(left + x - 1, prevY, left + x, y, edgeHex, priority)
      prevY = y
    }
  }

  function drawMiniSparkCurve(
    rect: Rect,
    left: number,
    values: readonly number[],
    min: number,
    max: number,
    colorHex: number,
    palette: Palette,
  ): void {
    const width = rect.x + rect.columns - 2 - left
    const top = (rect.y + 2) * 2
    const height = (rect.y + rect.rows - 1) * 2 - top
    if (width < 6 || height < 4) {
      return
    }
    const span = Math.max(1e-6, max - min)
    for (let x = 0; x < width; x++) {
      const back = ((width - 1 - x) / Math.max(1, width - 1)) * Math.min(40, Math.max(1, values.length - 1))
      const val = sampleHistory(values, back)
      const norm = clamp((val - min) / span, 0, 1)
      curveHeights[x] = top + height - 1 - norm * (height - 2)
    }
    surface.curve(left, top, width, height, curveHeights, colorHex, 0.36, palette.whiteHex, Math.min(8, width >> 2))
    traceBrailleCurveEdge(left, top, width, height, curveHeights, colorHex, palette, 4)
    const endY = curveHeights[width - 1] ?? top + height - 1
    surface.glow(left + width - 1, endY, 3.2, colorHex, 0.6, {
      left: rect.x + 1,
      top: rect.y * 2 + 1,
      right: rect.x + rect.columns - 1,
      bottom: (rect.y + rect.rows) * 2 - 1,
    })
  }

  function drawKpiRowPixels(
    frame: Frame,
    rects: readonly [Rect, Rect, Rect, Rect],
    state: AppState,
    palette: Palette,
  ): {
    readonly cpuVal: number
    readonly memUsedGiB: number
    readonly memRatio: number
    readonly rxVal: number
    readonly loadVal: number
  } {
    const snap = state.snapshot
    const [cpuCard, memCard, netCard, diskCard] = rects

    cpuShown.to(snap.cpu.total * 100)
    const cpuVal = cpuShown.update(frame)
    const cpuColorHex = loadHex(snap.cpu.total, palette)

    const memRatio = snap.memory.totalBytes > 0 ? clamp(snap.memory.usedBytes / snap.memory.totalBytes, 0, 1) : 0
    memShown.to(snap.memory.usedBytes / (1024 * 1024 * 1024))
    const memUsedGiB = memShown.update(frame)

    rxShown.to(snap.network.rxBytesPerSec)
    const rxVal = rxShown.update(frame)

    loadShown.to(snap.cpu.load1)
    const loadVal = loadShown.update(frame)

    // 1. CPU KPI Card
    surface.card(cpuCard, palette, cpuColorHex)
    const cpuStr = `${cpuVal.toFixed(1)}%`
    const cpuDigitsW = surface.digits(cpuCard.x + 2, (cpuCard.y + 2) * 2 + 1, cpuStr, palette.whiteHex)
    drawMiniSparkCurve(cpuCard, cpuCard.x + 4 + cpuDigitsW, state.history.cpu, 0, 1, cpuColorHex, palette)

    // 2. Memory KPI Card
    const memColorHex = loadHex(memRatio, palette)
    surface.card(memCard, palette, memColorHex)
    const memStr = `${memUsedGiB.toFixed(1)}G`
    const memDigitsW = surface.digits(memCard.x + 2, (memCard.y + 2) * 2, memStr, palette.whiteHex)
    drawMiniSparkCurve(memCard, memCard.x + 4 + memDigitsW, state.history.mem, 0, 1, memColorHex, palette)
    const denom = Math.max(1, snap.memory.totalBytes)
    surface.segmentedBar(
      memCard.x + 2,
      (memCard.y + memCard.rows - 1) * 2,
      memCard.columns - 4,
      [
        { share: snap.memory.appBytes / denom, color: palette.memAppHex },
        { share: snap.memory.wiredBytes / denom, color: palette.memWiredHex },
        { share: snap.memory.compressedBytes / denom, color: palette.memCompressedHex },
        { share: Math.min(snap.memory.cachedBytes, snap.memory.freeBytes) / denom, color: palette.memCachedHex },
      ],
      palette.raisedHex,
    )

    // 3. Network KPI Card with live packet flow comets!
    surface.card(netCard, palette, palette.netRxHex)
    const rateKpi = formatCompactKpiRate(rxVal)
    surface.digits(netCard.x + 2, (netCard.y + 2) * 2, rateKpi.num, palette.whiteHex)
    surface.drawPacketFlow(netCard, snap.network.rxBytesPerSec, snap.network.txBytesPerSec, frame.delta || 33, palette)

    // 4. Storage & Load KPI Card
    surface.card(diskCard, palette, palette.diskHex)
    const disks = snap.disks.slice(0, 2)
    for (let i = 0; i < disks.length; i++) {
      const d = disks[i]
      if (!d) {
        continue
      }
      const barY = (diskCard.y + 3 + i * 2) * 2
      if (barY < (diskCard.y + diskCard.rows) * 2 - 1) {
        surface.hBar(
          diskCard.x + 2,
          barY,
          diskCard.columns - 4,
          d.ratio,
          d.ratio >= 0.85 ? palette.highHex : palette.diskHex,
          palette.raisedHex,
          palette.panelHex,
        )
      }
    }

    return { cpuVal, memUsedGiB, memRatio, rxVal, loadVal }
  }

  function drawKpiRowText(
    frame: Frame,
    rects: readonly [Rect, Rect, Rect, Rect],
    state: AppState,
    palette: Palette,
    kpi: { readonly memRatio: number; readonly loadVal: number },
  ): void {
    const snap = state.snapshot
    const [cpuCard, memCard, netCard, diskCard] = rects
    const muted = panelStyle(palette, { fg: palette.muted })
    const faint = panelStyle(palette, { fg: palette.faint })
    const bold = panelStyle(palette, { fg: palette.fg, bold: true })

    // 1. CPU labels
    const cpuEnd = text(frame, cpuCard.x + 2, cpuCard.y + 1, "CPU", bold, cpuCard) + 1
    drawRightText(
      frame,
      { x: cpuCard.x, y: cpuCard.y + 1, columns: cpuCard.columns - 2, rows: 1 },
      cpuCard.y + 1,
      `usr ${Math.round(snap.cpu.user * 100)}% sys ${Math.round(snap.cpu.sys * 100)}%`,
      faint,
      cpuEnd,
    )

    // 2. Memory labels
    let memEnd = text(frame, memCard.x + 2, memCard.y + 1, "Memory", bold, memCard) + 1
    const memPctStr = formatPercent(kpi.memRatio, 0)
    const memCapStr = `/ ${formatBytesCompact(snap.memory.totalBytes)}`
    if (memEnd + widthOf(memCapStr) + widthOf(memPctStr) + 2 < memCard.x + memCard.columns - 2) {
      memEnd = text(frame, memEnd, memCard.y + 1, memCapStr, faint, memCard) + 1
    }
    drawRightText(
      frame,
      { x: memCard.x, y: memCard.y + 1, columns: memCard.columns - 2, rows: 1 },
      memCard.y + 1,
      memPctStr,
      panelStyle(palette, { fg: loadColor(kpi.memRatio, palette), bold: true }),
      memEnd,
    )

    // 3. Network labels
    let netEnd = text(frame, netCard.x + 2, netCard.y + 1, "Network", bold, netCard) + 1
    const txLabel = `▲ ${formatRate(snap.network.txBytesPerSec)}`
    if (netEnd + widthOf(snap.network.interfaceName) + widthOf(txLabel) + 2 < netCard.x + netCard.columns - 2) {
      netEnd = text(frame, netEnd, netCard.y + 1, snap.network.interfaceName, faint, netCard) + 1
    }
    drawRightText(
      frame,
      { x: netCard.x, y: netCard.y + 1, columns: netCard.columns - 2, rows: 1 },
      netCard.y + 1,
      txLabel,
      panelStyle(palette, { fg: palette.netTx }),
      netEnd,
    )
    if (netCard.columns >= 28) {
      drawRightText(
        frame,
        { x: netCard.x, y: netCard.y + 2, columns: netCard.columns - 2, rows: 1 },
        netCard.y + 2,
        `rx ${formatBytesCompact(snap.network.rxTotalBytes)}`,
        faint,
        netCard.x + 20,
      )
      drawRightText(
        frame,
        { x: netCard.x, y: netCard.y + 3, columns: netCard.columns - 2, rows: 1 },
        netCard.y + 3,
        `tx ${formatBytesCompact(snap.network.txTotalBytes)}`,
        faint,
        netCard.x + 20,
      )
    }

    // 4. Storage & Load labels
    const storEnd = text(frame, diskCard.x + 2, diskCard.y + 1, "Storage", bold, diskCard) + 1
    drawRightText(
      frame,
      { x: diskCard.x, y: diskCard.y + 1, columns: diskCard.columns - 2, rows: 1 },
      diskCard.y + 1,
      `load ${kpi.loadVal.toFixed(2)}`,
      muted,
      storEnd,
    )
    const disks = snap.disks.slice(0, 2)
    for (let i = 0; i < disks.length; i++) {
      const d = disks[i]
      if (!d) {
        continue
      }
      const rowY = diskCard.y + 2 + i * 2
      if (rowY >= diskCard.y + diskCard.rows - 1) {
        break
      }
      const statStr = `${formatBytesCompact(d.usedBytes)}/${formatBytesCompact(d.totalBytes)}`
      const labelRoom = Math.max(4, diskCard.columns - widthOf(statStr) - 5)
      const labelEnd = text(frame, diskCard.x + 2, rowY, truncate(d.label, labelRoom), muted, diskCard) + 1
      drawRightText(
        frame,
        { x: diskCard.x, y: rowY, columns: diskCard.columns - 2, rows: 1 },
        rowY,
        statStr,
        faint,
        labelEnd,
      )
    }
  }

  function drawMainChartPixels(
    frame: Frame,
    rect: Rect,
    state: AppState,
    palette: Palette,
  ): void {
    const mode = state.chartMode
    const accentHex = chartAccentHex(mode, palette)
    surface.card(rect, palette, accentHex)

    if (mode === "audio") {
      plot.width = 0
      plot.hoverAt = -1
      isoLabels = null
      currentAudio = audioClient
        ? audioClient.current(frame.time / 1000, state.audioSim)
        : createSilentAudioFrame()
      audioVis.drawPixelsAndOverlay(
        surface,
        overlay,
        rect,
        currentAudio,
        frame.delta || 33,
        palette,
        palette.panelHex,
      )
      return
    }

    if (mode === "iso") {
      plot.width = 0
      plot.hoverAt = -1
      const snap = state.snapshot
      const memRatio =
        snap.memory.totalBytes > 0 ? clamp(snap.memory.usedBytes / snap.memory.totalBytes, 0, 1) : 0
      wallCpuSmooth.to(snap.cpu.total)
      wallMemSmooth.to(memRatio)
      const sCpu = wallCpuSmooth.update(frame)
      const sMem = wallMemSmooth.update(frame)
      const dt = clamp((frame.delta || 33) / 1000, 0.004, 0.06)
      isoPhase += dt * (0.65 + sCpu * 0.55)
      isoLabels = drawIsoSystemStage(
        surface,
        overlay,
        rect,
        state,
        sCpu,
        sMem,
        isoPhase,
        palette,
      )
      return
    }

    isoLabels = null
    if (mode === "ridge") {
      plot.width = 0
      plot.hoverAt = -1
      return
    }

    plot.left = rect.x + 7
    plot.width = rect.columns - 9
    plot.top = (rect.y + 3) * 2
    plot.height = (rect.rows - 5) * 2
    plot.hoverAt = -1

    if (plot.width < 8 || plot.height < 6) {
      plot.width = 0
      return
    }

    if (mode === "net") {
      plot.primaryValues = state.history.netRx
      plot.secondaryValues = state.history.netTx
      plot.primaryLabel = "RX"
      plot.secondaryLabel = "TX"
      plot.primaryColor = palette.netRx
      plot.secondaryColor = palette.netTx
      plot.primaryHex = palette.netRxHex
      plot.secondaryHex = palette.netTxHex
      plot.formatVal = formatRate
      const maxRx = state.history.netRx.reduce((m, v) => (v > m ? v : m), 4096)
      const maxTx = state.history.netTx.reduce((m, v) => (v > m ? v : m), 4096)
      netPeakScale.to(Math.max(maxRx, maxTx, 8192) * 1.15)
      plot.peak = Math.max(8192, netPeakScale.update(frame))
    } else if (mode === "mem") {
      plot.primaryValues = state.history.mem
      plot.secondaryValues = state.history.memApp
      plot.primaryLabel = "Used"
      plot.secondaryLabel = "App"
      plot.primaryColor = palette.memCached
      plot.secondaryColor = palette.memApp
      plot.primaryHex = palette.memCachedHex
      plot.secondaryHex = palette.memAppHex
      plot.formatVal = (v) => formatPercent(v)
      plot.peak = 1
    } else {
      plot.primaryValues = state.history.cpu
      plot.secondaryValues = state.history.cpuUser
      plot.primaryLabel = "Total"
      plot.secondaryLabel = "User"
      plot.primaryColor = palette.accent
      plot.secondaryColor = palette.netRx
      plot.primaryHex = palette.accentHex
      plot.secondaryHex = palette.cyanHex
      plot.formatVal = (v) => formatPercent(v)
      plot.peak = 1
    }

    // Horizontal subtle pixel gridlines at 25%, 50%, 75%.
    for (let g = 1; g <= 3; g++) {
      const gy = plot.top + Math.round((plot.height * g) / 4)
      for (let x = plot.left; x < plot.left + plot.width; x += 2) {
        surface.dot(x, gy, palette.gridHex, 0.9)
      }
    }

    const levelOf = (val: number) =>
      plot.top + plot.height - clamp(val / Math.max(1e-6, plot.peak), 0, 1) * (plot.height - 1)

    const sampleSpan = Math.min(Math.max(1, plot.primaryValues.length - 1), Math.max(12, plot.width - 1))
    for (let x = 0; x < plot.width; x++) {
      const back = ((plot.width - 1 - x) / Math.max(1, plot.width - 1)) * sampleSpan
      curveHeights[x] = levelOf(sampleHistory(plot.primaryValues, back))
    }
    surface.curve(
      plot.left,
      plot.top,
      plot.width,
      plot.height,
      curveHeights,
      plot.primaryHex,
      0.34,
      palette.whiteHex,
      Math.min(8, plot.width >> 3),
    )
    traceBrailleCurveEdge(plot.left, plot.top, plot.width, plot.height, curveHeights, plot.primaryHex, palette, 4)

    for (let x = 0; x < plot.width; x++) {
      const back = ((plot.width - 1 - x) / Math.max(1, plot.width - 1)) * sampleSpan
      curveHeights[x] = levelOf(sampleHistory(plot.secondaryValues, back))
    }
    surface.curve(
      plot.left,
      plot.top,
      plot.width,
      plot.height,
      curveHeights,
      plot.secondaryHex,
      0.28,
      palette.whiteHex,
      Math.min(8, plot.width >> 3),
    )
    traceBrailleCurveEdge(plot.left, plot.top, plot.width, plot.height, curveHeights, plot.secondaryHex, palette, 5)

    const clip: PixelClip = {
      left: plot.left,
      top: plot.top,
      right: plot.left + plot.width,
      bottom: plot.top + plot.height,
    }

    // Pulsing live beacon on the leading right edge.
    plot.edgeY = levelOf(sampleHistory(plot.primaryValues, 0))
    const pulseR = 3.5 + 1.8 * Math.sin(frame.time / 320)
    surface.glow(plot.left + plot.width - 1, plot.edgeY, pulseR, plot.primaryHex, 0.82, clip)

    // Mouse hover scrubbing crosshair + floating glass tooltip backdrop.
    const ptr = frame.pointer
    const at = ptr.x - plot.left
    if (
      ptr.x >= 0 &&
      at >= 0 &&
      at < plot.width &&
      ptr.y * 2 >= plot.top &&
      ptr.y * 2 < plot.top + plot.height
    ) {
      plot.hoverAt = at
      const back = ((plot.width - 1 - at) / Math.max(1, plot.width - 1)) * sampleSpan
      plot.hoverPrimaryY = levelOf(sampleHistory(plot.primaryValues, back))
      plot.hoverSecondaryY = levelOf(sampleHistory(plot.secondaryValues, back))
      surface.glow(plot.left + at, plot.hoverPrimaryY, 4, palette.whiteHex, 0.45, clip)
      surface.glow(plot.left + at, plot.hoverSecondaryY, 3.5, palette.whiteHex, 0.35, clip)

      const tipW = 24
      plot.tipX = at + tipW + 4 < plot.width ? plot.left + at + 3 : Math.max(plot.left, plot.left + at - tipW - 2)
      plot.tipY = clamp(Math.floor(plot.hoverPrimaryY / 2) - 2, rect.y + 3, rect.y + rect.rows - 5)
      surface.block(plot.tipX, plot.tipY * 2, plot.tipX + tipW, (plot.tipY + 3) * 2, palette.raisedHex)
    }
  }

  function drawMainChartText(frame: Frame, rect: Rect, state: AppState, palette: Palette): void {
    const bold = panelStyle(palette, { fg: palette.fg, bold: true })
    const faint = panelStyle(palette, { fg: palette.faint })
    const muted = panelStyle(palette, { fg: palette.muted })

    let tx = rect.x + 2
    tx = text(frame, tx, rect.y + 1, chartModeLabel(state.chartMode), bold, rect) + 2

    // Mode tabs [1:CPU] [2:NET] [3:MEM] [4:RIDGE] [5:AUDIO] [6:ISO] (compact when narrow)
    const compactTabs = rect.columns < 76
    const modes: readonly (readonly [string, ChartMode, string])[] = [
      ["1", "cpu", compactTabs ? "C" : "CPU"],
      ["2", "net", compactTabs ? "N" : "NET"],
      ["3", "mem", compactTabs ? "M" : "MEM"],
      ["4", "ridge", compactTabs ? "R" : "RIDGE"],
      ["5", "audio", compactTabs ? "A" : "AUDIO"],
      ["6", "iso", compactTabs ? "I" : "ISO"],
    ]
    for (let i = 0; i < modes.length; i++) {
      const m = modes[i]
      if (!m) {
        continue
      }
      const pill = ` ${m[0]}:${m[2]} `
      if (tx + widthOf(pill) > rect.x + rect.columns - 2) {
        continue
      }
      const active = state.chartMode === m[1]
      const style: StyleInput = active
        ? { bg: palette.accentBg, fg: palette.accentFg, bold: true }
        : panelStyle(palette, { fg: palette.faint })
      tx = text(frame, tx, rect.y + 1, pill, style, rect) + 1
    }

    if (state.chartMode === "audio") {
      const src = audioClient ? audioClient.statusLabel(state.audioSim) : "SYNTH DEMO"
      audioVis.drawText(frame, rect, currentAudio, src, palette, { bg: palette.panel })
      return
    }

    if (state.chartMode === "iso") {
      drawIsoStageCallouts(frame, rect, isoLabels, state, palette)
      return
    }

    if (state.chartMode === "ridge") {
      const stageRect: Rect = {
        x: rect.x + 2,
        y: rect.y + 2,
        columns: Math.max(0, rect.columns - 4),
        rows: Math.max(0, rect.rows - 4),
      }
      braille.drawRidgeline(
        frame,
        stageRect,
        state.history.coreSlices,
        frame.time / 1000,
        palette.panelHex,
        palette,
        20,
      )
      text(frame, rect.x + 2, rect.y + rect.rows - 2, "C00", faint)
      drawRightText(
        frame,
        { x: rect.x + 2, y: rect.y + rect.rows - 2, columns: rect.columns - 4, rows: 1 },
        rect.y + rect.rows - 2,
        `C${String(Math.max(0, state.snapshot.cpu.coreCount - 1)).padStart(2, "0")} · 3D braille horizon`,
        faint,
      )
      return
    }

    // Legend on top right
    const legendStr = `● ${plot.primaryLabel}  ● ${plot.secondaryLabel}`
    const legendX = rect.x + rect.columns - widthOf(legendStr) - 2
    if (legendX > tx + 1) {
      let lx = legendX
      lx = text(frame, lx, rect.y + 1, "● ", panelStyle(palette, { fg: plot.primaryColor }))
      lx = text(frame, lx, rect.y + 1, `${plot.primaryLabel}  `, muted)
      lx = text(frame, lx, rect.y + 1, "● ", panelStyle(palette, { fg: plot.secondaryColor }))
      text(frame, lx, rect.y + 1, plot.secondaryLabel, muted)
    }

    if (plot.width <= 0) {
      return
    }

    // Y-axis ticks
    const topLabel = state.chartMode === "net" ? formatCompactKpiRate(plot.peak).num : "100%"
    const midLabel = state.chartMode === "net" ? formatCompactKpiRate(plot.peak * 0.5).num : "50%"
    text(frame, rect.x + 2, rect.y + 3, padLeft(topLabel, 4), faint)
    if (rect.rows >= 8) {
      text(frame, rect.x + 2, rect.y + 3 + Math.floor((rect.rows - 5) / 2), padLeft(midLabel, 4), faint)
    }
    text(frame, rect.x + 2, rect.y + rect.rows - 3, padLeft("0", 4), faint)

    // Bottom hint / sample span
    const windowSec = Math.round((Math.min(plot.width, state.history.cpu.length) * state.intervalMs) / 1000)
    text(frame, plot.left, rect.y + rect.rows - 2, `-${windowSec}s`, faint)
    drawRightText(
      frame,
      { x: plot.left, y: rect.y + rect.rows - 2, columns: plot.width, rows: 1 },
      rect.y + rect.rows - 2,
      plot.hoverAt >= 0 ? "scrubbing" : "now (hover chart to inspect)",
      faint,
    )

    // Glowing leading-edge dot
    surface.mark(frame, plot.left + plot.width - 1, Math.floor(plot.edgeY / 2), 0x25cf, palette.whiteHex)

    if (plot.hoverAt < 0) {
      return
    }

    // Vertical hairline and curve intersection markers
    const startRow = Math.floor(plot.top / 2)
    const endRow = Math.floor((plot.top + plot.height) / 2)
    for (let row = startRow; row < endRow; row++) {
      surface.mark(frame, plot.left + plot.hoverAt, row, 0x2502, palette.mutedHex)
    }
    surface.mark(frame, plot.left + plot.hoverAt, Math.floor(plot.hoverPrimaryY / 2), 0x25cf, palette.whiteHex)
    surface.mark(frame, plot.left + plot.hoverAt, Math.floor(plot.hoverSecondaryY / 2), 0x25cf, palette.whiteHex)

    // Floating glass tooltip
    const sampleSpan = Math.min(Math.max(1, plot.primaryValues.length - 1), Math.max(12, plot.width - 1))
    const back = ((plot.width - 1 - plot.hoverAt) / Math.max(1, plot.width - 1)) * sampleSpan
    const ageSec = Math.round((back * state.intervalMs) / 1000)
    const pVal = plot.formatVal(sampleHistory(plot.primaryValues, back))
    const sVal = plot.formatVal(sampleHistory(plot.secondaryValues, back))

    const tipW = 24
    const tipBg = frame.styles.style(palette.surfaceRaised)
    for (let r = plot.tipY; r < plot.tipY + 3; r++) {
      for (let c = plot.tipX; c < plot.tipX + tipW; c++) {
        setCell(frame.cells, c, r, 0x20, tipBg)
      }
    }
    text(
      frame,
      plot.tipX + 2,
      plot.tipY,
      ageSec === 0 ? "Now" : `-${ageSec}s ago`,
      raisedStyle(palette, { fg: palette.muted }),
    )
    text(frame, plot.tipX + 2, plot.tipY + 1, "● ", raisedStyle(palette, { fg: plot.primaryColor }))
    text(frame, plot.tipX + 4, plot.tipY + 1, plot.primaryLabel, raisedStyle(palette, { fg: palette.muted }))
    drawRightText(
      frame,
      { x: plot.tipX, y: plot.tipY + 1, columns: tipW - 2, rows: 1 },
      plot.tipY + 1,
      pVal,
      raisedStyle(palette, { fg: palette.fg, bold: true }),
    )
    text(frame, plot.tipX + 2, plot.tipY + 2, "● ", raisedStyle(palette, { fg: plot.secondaryColor }))
    text(frame, plot.tipX + 4, plot.tipY + 2, plot.secondaryLabel, raisedStyle(palette, { fg: palette.muted }))
    drawRightText(
      frame,
      { x: plot.tipX, y: plot.tipY + 2, columns: tipW - 2, rows: 1 },
      plot.tipY + 2,
      sVal,
      raisedStyle(palette, { fg: palette.fg, bold: true }),
    )
  }

  function drawDieCardPixels(
    frame: Frame,
    rect: Rect,
    state: AppState,
    smoothedCores: readonly number[],
    palette: Palette,
  ): void {
    const peak = smoothedCores.reduce((m, v) => (v > m ? v : m), 0)
    surface.card(
      rect,
      palette,
      state.rightPanelMode === "radar" ? palette.cyanHex : thermalCoreHex(peak, palette),
    )
    if (state.rightPanelMode === "radar") {
      dieHover = { hoveredCore: -1, hoveredUsage: 0 }
      return
    }
    dieHover = drawHexSiliconDie(
      surface,
      rect,
      smoothedCores,
      frame.time / 1000,
      frame.pointer.x,
      frame.pointer.y,
      palette,
    )
    // Thermal scale swatches in top-right when not hovering a core
    if (dieHover.hoveredCore < 0 && rect.columns >= 36) {
      const startX = rect.x + rect.columns - 16
      for (let step = 0; step < 5; step++) {
        surface.block(
          startX + step * 2,
          (rect.y + 1) * 2,
          startX + step * 2 + 2,
          (rect.y + 2) * 2,
          thermalCoreHex(step / 4, palette),
        )
      }
    }
  }

  function drawDieCardText(
    frame: Frame,
    rect: Rect,
    state: AppState,
    smoothedCores: readonly number[],
    palette: Palette,
  ): void {
    const bold = panelStyle(palette, { fg: palette.fg, bold: true })
    const faint = panelStyle(palette, { fg: palette.faint })

    if (state.rightPanelMode === "radar") {
      text(frame, rect.x + 2, rect.y + 1, "Polar Radar", bold, rect)
      drawRightText(
        frame,
        { x: rect.x, y: rect.y + 1, columns: rect.columns - 2, rows: 1 },
        rect.y + 1,
        "d: die",
        faint,
      )
      const snap = state.snapshot
      const memRatio = snap.memory.totalBytes > 0 ? clamp(snap.memory.usedBytes / snap.memory.totalBytes, 0, 1) : 0
      const diskRatio = snap.disks[0]?.ratio ?? 0
      const loadRatio = clamp(snap.cpu.load1 / Math.max(1, snap.cpu.coreCount), 0, 1)
      const rxRatio = clamp(Math.log10(1 + snap.network.rxBytesPerSec / 4096) / 4.5, 0, 1)
      const txRatio = clamp(Math.log10(1 + snap.network.txBytesPerSec / 4096) / 4.5, 0, 1)
      const radarRect: Rect = {
        x: rect.x + 2,
        y: rect.y + 2,
        columns: Math.max(0, rect.columns - 4),
        rows: Math.max(0, rect.rows - 3),
      }
      braille.drawPolarRadar(
        frame,
        radarRect,
        [
          { label: "CPU", value: snap.cpu.total },
          { label: "MEM", value: memRatio },
          { label: "RX", value: rxRatio },
          { label: "TX", value: txRatio },
          { label: "DSK", value: diskRatio },
          { label: "LD", value: loadRatio },
        ],
        frame.time / 1000,
        palette.panelHex,
        palette,
      )
      return
    }

    text(frame, rect.x + 2, rect.y + 1, "Silicon Die", bold, rect)

    if (dieHover.hoveredCore >= 0) {
      const note = `C${String(dieHover.hoveredCore).padStart(2, "0")} · ${formatPercent(dieHover.hoveredUsage, 0)}`
      drawRightText(
        frame,
        { x: rect.x, y: rect.y + 1, columns: rect.columns - 2, rows: 1 },
        rect.y + 1,
        note,
        panelStyle(palette, { fg: loadColor(dieHover.hoveredUsage, palette), bold: true }),
      )
    } else if (rect.columns >= 36) {
      text(frame, rect.x + rect.columns - 21, rect.y + 1, "cool", faint)
      text(frame, rect.x + rect.columns - 5, rect.y + 1, "hot", faint)
    }

    let hottestIdx = 0
    let hottestVal = 0
    for (let i = 0; i < smoothedCores.length; i++) {
      const v = smoothedCores[i] ?? 0
      if (v > hottestVal) {
        hottestVal = v
        hottestIdx = i
      }
    }
    const footerY = rect.y + rect.rows - 2
    if (footerY > rect.y + 2) {
      text(
        frame,
        rect.x + 2,
        footerY,
        `${state.snapshot.cpu.coreCount} cores`,
        faint,
        rect,
      )
      drawRightText(
        frame,
        { x: rect.x, y: footerY, columns: rect.columns - 2, rows: 1 },
        footerY,
        `peak C${String(hottestIdx).padStart(2, "0")} ${Math.round(hottestVal * 100)}%`,
        panelStyle(palette, { fg: loadColor(hottestVal, palette) }),
      )
    }
  }

  function drawProcessesCard(
    frame: Frame,
    rect: Rect,
    state: AppState,
    palette: Palette,
    visible: readonly ProcessInfo[],
    callbacks: ViewCallbacks,
  ): void {
    const inner = inset(rect, [1, 2])
    if (inner.columns < 24 || inner.rows < 3) {
      return
    }

    const [titleRow, contentRect] = split2(inner, "rows", 1, -1)
    const countLabel = processCountLabel(state, visible.length)
    const titleStr = `Processes · ${countLabel}`
    text(frame, titleRow.x, titleRow.y, titleStr, panelStyle(palette, { fg: palette.fg, bold: true }))
    drawRightText(
      frame,
      titleRow,
      titleRow.y,
      sortBadge(state.sortKey, state.sortDir),
      panelStyle(palette, { fg: palette.accent, bold: true }),
    )

    const showFilterRow = state.filterActive || state.filter.length > 0
    const [filterRect, tableRect]: readonly [Rect, Rect] = showFilterRow
      ? split2(contentRect, "rows", 1, -1)
      : [EMPTY_RECT, contentRect]

    const wide = tableRect.columns >= 72
    const columns = buildProcessColumns(state, wide)

    const rows: readonly TableRow[] = visible.map((proc) => {
      const id = processRowId(proc, state.groupByApp)
      const heat = cpuHeatBar(proc.cpu)
      if (state.groupByApp) {
        return {
          value: id,
          cells: [
            String(proc.processCount),
            proc.appGroup,
            heat,
            proc.cpu.toFixed(1),
            proc.mem.toFixed(1),
            formatBytesCompact(proc.rssBytes),
          ],
        }
      }
      if (wide) {
        return {
          value: id,
          cells: [
            String(proc.pid),
            proc.name,
            proc.user,
            heat,
            proc.cpu.toFixed(1),
            proc.mem.toFixed(1),
            formatBytesCompact(proc.rssBytes),
            proc.elapsed,
          ],
        }
      }
      return {
        value: id,
        cells: [
          String(proc.pid),
          proc.name,
          heat,
          proc.cpu.toFixed(1),
          formatBytesCompact(proc.rssBytes),
        ],
      }
    })

    const drawFilter = () => {
      if (!showFilterRow || filterRect.rows <= 0) {
        return
      }
      const labelW = 8
      text(
        frame,
        filterRect.x,
        filterRect.y,
        "Filter: ",
        panelStyle(palette, {
          fg: state.filterActive ? palette.accent : palette.muted,
          bold: state.filterActive,
        }),
      )
      const fieldRect: Rect = {
        x: filterRect.x + labelW,
        y: filterRect.y,
        columns: Math.max(4, filterRect.columns - labelW),
        rows: 1,
      }
      if (state.filterActive) {
        Input.Root(
          frame,
          {
            id: "proc-filter",
            label: "Process filter",
            style: palette.surfacePanel,
            value: state.filter,
            placeholder: "name, user, pid...",
            onValueChange: (val) => callbacks.onFilterChange(val),
            onSubmit: () => callbacks.onFilterSubmit(),
          },
          (root) => Input.Field(root, fieldRect),
        )
        if (state.modal === "none") {
          frame.focus("proc-filter")
        }
      } else {
        text(
          frame,
          fieldRect.x,
          fieldRect.y,
          truncate(`${state.filter}  (press / to edit, Esc to clear)`, fieldRect.columns),
          panelStyle(palette, { fg: palette.accent }),
        )
      }
    }

    const drawTable = () => {
      if (rows.length === 0) {
        text(
          frame,
          tableRect.x,
          tableRect.y + 1,
          state.filter.length > 0 ? `No processes match "${state.filter}"` : "No processes sampled yet",
          panelStyle(palette, { fg: palette.muted }),
        )
        return
      }
      Table.Root(
        frame,
        {
          id: "process-table",
          label: "Processes",
          style: palette.surfacePanel,
          columns,
          rows,
          highlighted: state.selectedId,
          wheelAsArrows: true,
          typeahead: false,
          spaceSelects: false,
          onHighlight: (val) => callbacks.onHighlightProcess(val),
          onValueChange: (val) => callbacks.onOpenDetail(val),
        },
        (root) => {
          Table.Content(root, tableRect)
          // Overlay color-coded HEAT bar cells onto each visible row while preserving row bg.
          const gap = frame.spacing.columnGap
          const trailingCols = trailingProcessWidth(state.groupByApp, wide, gap)
          const heatX = tableRect.x + tableRect.columns - trailingCols - gap - 5
          const offset = root.state.offset
          const visibleRows = Math.max(0, tableRect.rows - 1)
          const currentId = root.api.current()
          if (heatX > tableRect.x + 8) {
            for (let r = 0; r < visibleRows && offset + r < visible.length; r++) {
              const proc = visible[offset + r]
              if (!proc) {
                continue
              }
              const rowId = processRowId(proc, state.groupByApp)
              const rowBg = rowId === currentId ? palette.rowSelectedBg : palette.panel
              const heatFg = loadColor(proc.cpu / 100, palette)
              text(
                frame,
                heatX,
                tableRect.y + 1 + r,
                cpuHeatBar(proc.cpu),
                { fg: heatFg, bg: rowBg },
                tableRect,
              )
            }
          }
        },
      )
      if (!state.filterActive && state.modal === "none") {
        frame.focus("process-table")
      }
    }

    if (state.filterActive) {
      drawFilter()
      drawTable()
    } else {
      drawTable()
      drawFilter()
    }
  }

  function drawDialogs(
    frame: Frame,
    state: AppState,
    palette: Palette,
    selected: ProcessInfo | null,
    callbacks: ViewCallbacks,
  ): void {
    const modalW = clamp(frame.rect.columns - 8, 36, 68)
    const detailRect = center(frame.rect, modalW, clamp(frame.rect.rows - 6, 12, 16))
    const killRect = center(frame.rect, clamp(frame.rect.columns - 10, 38, 56), 11)
    const helpRect = center(frame.rect, clamp(frame.rect.columns - 8, 44, 66), 19)

    Dialog.Root(
      frame,
      {
        id: "detail-dialog",
        label: "Process details",
        title: selected ? `Process · ${selected.name} (${selected.pid})` : "Process details",
        open: state.modal === "detail",
        onOpenChange: (open) => {
          if (!open) {
            callbacks.onCloseModal()
          }
        },
        keys: (key) => callbacks.onModalKey(key, frame),
      },
      (root) =>
        Dialog.Content(root, detailRect, () => {
          paint(frame, detailRect, palette.surfaceOverlay)
          const box = drawBox(frame.cells, detailRect, {
            border: "rounded",
            style: frame.styles.style({ fg: palette.focusBorder, bg: palette.surfaceOverlay.bg }),
            title: selected
              ? `${truncate(selected.name, detailRect.columns - 14)} · PID ${selected.pid}`
              : "Process",
            titleStyle: frame.styles.style({
              fg: palette.accent,
              bg: palette.surfaceOverlay.bg,
              bold: true,
            }),
          })
          const inner = inset(box, [0, 1])
          if (!selected) {
            text(frame, inner.x, inner.y + 1, "No process selected.", overlayStyle(palette, { fg: palette.muted }))
            return
          }
          const pairs: readonly (readonly [string, string])[] = [
            ["PID / PPID", `${selected.pid} / ${selected.ppid}   State: ${selected.state}`],
            ["User", selected.user || "unknown"],
            [
              "App Group",
              selected.processCount > 1
                ? `${selected.appGroup} (${selected.processCount} procs)`
                : selected.appGroup,
            ],
            [
              "CPU / MEM",
              `${selected.cpu.toFixed(1)}% CPU   ·   ${selected.mem.toFixed(1)}% MEM   ·   ${formatBytes(selected.rssBytes)} RSS`,
            ],
            ["Elapsed", selected.elapsed],
          ]
          let y = inner.y + 1
          for (let i = 0; i < pairs.length && y < inner.y + inner.rows - 3; i++) {
            const item = pairs[i]
            if (!item) {
              continue
            }
            text(frame, inner.x, y, item[0], overlayStyle(palette, { fg: palette.muted }))
            text(
              frame,
              inner.x + 12,
              y,
              truncate(item[1], inner.columns - 12),
              overlayStyle(palette, { fg: palette.fg, bold: i === 3 }),
            )
            y += 1
          }
          if (y < inner.y + inner.rows - 2) {
            y += 1
            text(frame, inner.x, y, "Command", overlayStyle(palette, { fg: palette.muted }))
            y += 1
            const wrapped = wrap(selected.command, inner.columns)
            for (let i = 0; i < wrapped.length && y < inner.y + inner.rows - 1; i++) {
              text(frame, inner.x, y, wrapped[i] ?? "", overlayStyle(palette, { fg: palette.fg }))
              y += 1
            }
          }
          text(
            frame,
            inner.x,
            inner.y + inner.rows - 1,
            "k: signal   c: copy command   Esc: close",
            overlayStyle(palette, { fg: palette.accent }),
          )
        }),
    )

    Dialog.Root(
      frame,
      {
        id: "kill-dialog",
        label: "Send signal",
        title: "Send signal",
        open: state.modal === "kill",
        onOpenChange: (open) => {
          if (!open) {
            callbacks.onCloseModal()
          }
        },
        keys: (key) => callbacks.onModalKey(key, frame),
      },
      (root) =>
        Dialog.Content(root, killRect, () => {
          paint(frame, killRect, palette.surfaceOverlay)
          const box = drawBox(frame.cells, killRect, {
            border: "rounded",
            style: frame.styles.style({ fg: palette.high, bg: palette.surfaceOverlay.bg }),
            title: "Confirm Signal",
            titleStyle: frame.styles.style({
              fg: palette.high,
              bg: palette.surfaceOverlay.bg,
              bold: true,
            }),
          })
          const inner = inset(box, [0, 1])
          if (!selected) {
            return
          }
          text(
            frame,
            inner.x,
            inner.y + 1,
            truncate(`Target: ${selected.name} (PID ${selected.pid}, user ${selected.user})`, inner.columns),
            overlayStyle(palette, { fg: palette.fg, bold: true }),
          )
          const signals: readonly SignalChoice[] = ["SIGTERM", "SIGKILL", "SIGINT"]
          let sx = inner.x
          sx = text(frame, sx, inner.y + 3, "Signal: ", overlayStyle(palette, { fg: palette.muted }))
          for (let i = 0; i < signals.length; i++) {
            const sig = signals[i]
            if (!sig) {
              continue
            }
            const active = sig === state.pendingSignal
            const style: StyleInput = active
              ? { bg: palette.high, fg: palette.bg, bold: true }
              : overlayStyle(palette, { fg: palette.muted })
            sx = text(frame, sx, inner.y + 3, ` ${i + 1}:${sig} `, style) + 1
          }
          const warning = state.demoMode
            ? "Demo mode: signal will be simulated without stopping any OS process."
            : "This sends a real OS signal to the selected PID."
          text(frame, inner.x, inner.y + 5, truncate(warning, inner.columns), overlayStyle(palette, { fg: palette.mid }))
          text(
            frame,
            inner.x,
            inner.y + inner.rows - 1,
            "y / Enter: send signal   1/2/3: choose   n / Esc: cancel",
            overlayStyle(palette, { fg: palette.accent }),
          )
        }),
    )

    Dialog.Root(
      frame,
      {
        id: "help-dialog",
        label: "Keybindings",
        title: "Keybindings",
        open: state.modal === "help",
        onOpenChange: (open) => {
          if (!open) {
            callbacks.onCloseModal()
          }
        },
        keys: (key) => callbacks.onModalKey(key, frame),
      },
      (root) =>
        Dialog.Content(root, helpRect, () => {
          paint(frame, helpRect, palette.surfaceOverlay)
          const box = drawBox(frame.cells, helpRect, {
            border: "rounded",
            style: frame.styles.style({ fg: palette.focusBorder, bg: palette.surfaceOverlay.bg }),
            title: "tuitop · Keybindings",
            titleStyle: frame.styles.style({
              fg: palette.accent,
              bg: palette.surfaceOverlay.bg,
              bold: true,
            }),
          })
          const inner = inset(box, [0, 1])
          const entries: readonly (readonly [string, string])[] = [
            ["1-6", "Switch stage (CPU / Net / Mem / Ridge / Audio / ISO)"],
            ["d", "Toggle right panel (Hex Silicon Die / Braille Radar)"],
            ["v / Tab", "Show or hide Processes panel (expand visualizers)"],
            ["w / b", "Toggle wall (b cycles Aurora / Braille Ridge / Audio)"],
            ["a", "Toggle audio source (Live System Audio / Synth Demo)"],
            ["Mouse hover", "Scrub main chart history & inspect Silicon Die cores"],
            ["↑ / ↓ / wheel", "Move selection in process list"],
            ["/", "Filter processes by name, app, user, or PID"],
            ["s / c / m / p / n", "Cycle or pick sort column (CPU, MEM, PID, NAME)"],
            ["r / g", "Reverse sort order / group processes by application"],
            ["Enter / k", "Inspect process details (c copies) / send signal"],
            ["Space / + / -", "Pause sampling / adjust interval (0.5s to 5.0s)"],
            ["t", "Cycle theme (Obsidian, Tokyo Night, Nord, Daylight)"],
            ["? / Esc / q", "Toggle help, close dialog, or quit"],
          ]
          for (let i = 0; i < entries.length && inner.y + 1 + i < inner.y + inner.rows - 1; i++) {
            const pair = entries[i]
            if (!pair) {
              continue
            }
            const rowY = inner.y + 1 + i
            text(frame, inner.x, rowY, pair[0], overlayStyle(palette, { fg: palette.accent, bold: true }))
            text(frame, inner.x + 19, rowY, truncate(pair[1], inner.columns - 19), overlayStyle(palette, { fg: palette.fg }))
          }
          text(frame, inner.x, inner.y + inner.rows - 1, "Press ? or Esc to close", overlayStyle(palette, { fg: palette.muted }))
        }),
    )
  }

  function renderWallMode(frame: Frame, state: AppState, palette: Palette): void {
    const snap = state.snapshot
    const memRatio = snap.memory.totalBytes > 0 ? clamp(snap.memory.usedBytes / snap.memory.totalBytes, 0, 1) : 0
    const netNorm = clamp(Math.log10(1 + (snap.network.rxBytesPerSec + snap.network.txBytesPerSec) / 4096) / 5, 0, 1)

    const [headerRect, stageRect, footerRect] = split3(frame.rect, "rows", 1, -1, 1)
    surface.resize(frame.rect.columns, frame.rect.rows, palette.bgHex)
    overlay.reset(frame.rect)

    if (state.wallStyle === "audio") {
      currentAudio = audioClient
        ? audioClient.current(frame.time / 1000, state.audioSim)
        : createSilentAudioFrame()
      audioVis.drawPixelsAndOverlay(
        surface,
        overlay,
        stageRect,
        currentAudio,
        frame.delta || 33,
        palette,
        palette.bgHex,
      )
      surface.flush(frame, frame.rect)
      overlay.flush(frame, surface)
      drawHeader(frame, headerRect, state, palette)
      drawFooter(frame, footerRect, state, palette)
      const src = audioClient ? audioClient.statusLabel(state.audioSim) : "SYNTH DEMO"
      audioVis.drawText(frame, stageRect, currentAudio, src, palette, { bg: palette.bg })
      return
    }

    if (state.wallStyle === "ridge") {
      surface.flush(frame, frame.rect)
      braille.drawRidgeline(
        frame,
        inset(stageRect, [1, 2]),
        state.history.coreSlices,
        frame.time / 1000,
        palette.bgHex,
        palette,
        34,
      )
      drawHeader(frame, headerRect, state, palette)
      drawFooter(frame, footerRect, state, palette)
      const banner = `CPU ${(snap.cpu.total * 100).toFixed(1)}%  ·  MEM ${formatBytesCompact(snap.memory.usedBytes)}/${formatBytesCompact(snap.memory.totalBytes)}  ·  NET ▼ ${formatRate(snap.network.rxBytesPerSec)} ▲ ${formatRate(snap.network.txBytesPerSec)}`
      text(frame, 2, stageRect.y, truncate(banner, stageRect.columns - 4), bgStyle(palette, { fg: palette.accent, bold: true }))
      return
    }

    wallCpuSmooth.to(snap.cpu.total)
    wallMemSmooth.to(memRatio)
    wallNetSmooth.to(netNorm)
    const smoothCpu = wallCpuSmooth.update(frame)
    const smoothMem = wallMemSmooth.update(frame)
    const smoothNet = wallNetSmooth.update(frame)
    surface.drawTelemetryWall(
      stageRect,
      smoothCpu,
      smoothMem,
      smoothNet,
      frame.delta || 33,
      palette,
    )

    // Floating center HUD card over the reactive shader wall.
    const hudRect = center(stageRect, clamp(stageRect.columns - 12, 38, 56), 10)
    surface.card(hudRect, palette, thermalCoreHex(smoothCpu, palette), false)
    const cpuLabel = `${(smoothCpu * 100).toFixed(1)}%`
    surface.digits(hudRect.x + 3, (hudRect.y + 2) * 2 + 1, cpuLabel, palette.whiteHex)
    const memLabel = `${(snap.memory.usedBytes / (1024 * 1024 * 1024)).toFixed(1)}G`
    surface.digits(hudRect.x + Math.max(25, hudRect.columns - 23), (hudRect.y + 2) * 2 + 1, memLabel, palette.accentHex)

    surface.flush(frame, frame.rect)
    drawHeader(frame, headerRect, state, palette)
    drawFooter(frame, footerRect, state, palette)

    text(frame, hudRect.x + 3, hudRect.y + 1, "CPU LOAD", panelStyle(palette, { fg: palette.muted }))
    text(
      frame,
      hudRect.x + Math.max(25, hudRect.columns - 23),
      hudRect.y + 1,
      `MEMORY (${Math.round(memRatio * 100)}%)`,
      panelStyle(palette, { fg: palette.muted }),
    )
    text(
      frame,
      hudRect.x + 3,
      hudRect.y + 6,
      truncate(
        `NET ${snap.network.interfaceName}  ▼ ${formatRate(snap.network.rxBytesPerSec)}   ▲ ${formatRate(snap.network.txBytesPerSec)}`,
        hudRect.columns - 6,
      ),
      panelStyle(palette, { fg: palette.netRx }),
    )
    text(
      frame,
      hudRect.x + 3,
      hudRect.y + 8,
      truncate(`Ambient Telemetry Shader · ${snap.cpu.coreCount} cores · w / Esc`, hudRect.columns - 6),
      panelStyle(palette, { fg: palette.faint }),
    )
  }

  function render(frame: Frame, state: AppState, callbacks: ViewCallbacks): void {
    const palette = getPalette(state.themeIndex)
    frame.theme = palette.theme

    if (frame.rect.columns < 40 || frame.rect.rows < 12) {
      paint(frame, frame.rect, palette.surfaceBg)
      text(
        frame,
        1,
        1,
        "tuitop needs at least 40x12 cells. Resize terminal or press q to quit.",
        bgStyle(palette, { fg: palette.mid, bold: true }),
      )
      return
    }

    if (state.wallMode) {
      renderWallMode(frame, state, palette)
      return
    }

    surface.resize(frame.rect.columns, frame.rect.rows, palette.bgHex)
    overlay.reset(frame.rect)

    const [headerRect, bodyOuter, footerRect] = split3(frame.rect, "rows", 1, -1, 1)
    const wideLayout = frame.rect.columns >= 122 && frame.rect.rows >= 31
    const mediumLayout = !wideLayout && frame.rect.columns >= 88 && frame.rect.rows >= 22
    const workspace = inset(bodyOuter, wideLayout ? [1, 2] : [0, 1])
    const visible = selectVisibleProcesses(state)
    const selected = findSelectedProcess(state, visible)
    const smoothedCores = syncCoreTransitions(frame, state.snapshot.cpu.cores)

    if (!wideLayout && !mediumLayout) {
      if (!state.showProcesses) {
        // Pure telemetry compact view: full-height CPU curve + Vitals side-by-side
        const [cpuCard, vitalsCard] = split2(workspace, "columns", -3, -2, 1)
        const cpuHex = loadHex(state.snapshot.cpu.total, palette)
        surface.card(cpuCard, palette, cpuHex)
        drawMiniSparkCurve(cpuCard, cpuCard.x + 2, state.history.cpu, 0, 1, cpuHex, palette)

        const mem = state.snapshot.memory
        const memRatio = mem.totalBytes > 0 ? clamp(mem.usedBytes / mem.totalBytes, 0, 1) : 0
        surface.card(vitalsCard, palette, loadHex(memRatio, palette))
        const denom = Math.max(1, mem.totalBytes)
        surface.segmentedBar(
          vitalsCard.x + 2,
          (vitalsCard.y + 2) * 2,
          vitalsCard.columns - 4,
          [
            { share: mem.appBytes / denom, color: palette.memAppHex },
            { share: mem.wiredBytes / denom, color: palette.memWiredHex },
            { share: mem.compressedBytes / denom, color: palette.memCompressedHex },
          ],
          palette.raisedHex,
        )
        const firstDisk = state.snapshot.disks[0]
        if (firstDisk && vitalsCard.rows >= 5) {
          surface.hBar(
            vitalsCard.x + 2,
            (vitalsCard.y + 4) * 2,
            vitalsCard.columns - 4,
            firstDisk.ratio,
            palette.diskHex,
            palette.raisedHex,
            palette.panelHex,
          )
        }
        surface.flush(frame, frame.rect)
        overlay.flush(frame, surface)
        drawHeader(frame, headerRect, state, palette)
        const cpuTitleEnd =
          text(
            frame,
            cpuCard.x + 2,
            cpuCard.y + 1,
            `CPU · ${formatPercent(state.snapshot.cpu.total)}`,
            panelStyle(palette, { fg: palette.fg, bold: true }),
            cpuCard,
          ) + 1
        drawRightText(
          frame,
          { x: cpuCard.x, y: cpuCard.y + 1, columns: cpuCard.columns - 2, rows: 1 },
          cpuCard.y + 1,
          `usr ${Math.round(state.snapshot.cpu.user * 100)}% sys ${Math.round(state.snapshot.cpu.sys * 100)}%`,
          panelStyle(palette, { fg: palette.faint }),
          cpuTitleEnd,
        )
        const memTitleEnd =
          text(
            frame,
            vitalsCard.x + 2,
            vitalsCard.y + 1,
            `MEM ${formatBytesCompact(mem.usedBytes)}/${formatBytesCompact(mem.totalBytes)}`,
            panelStyle(palette, { fg: palette.fg, bold: true }),
            vitalsCard,
          ) + 1
        drawRightText(
          frame,
          { x: vitalsCard.x, y: vitalsCard.y + 1, columns: vitalsCard.columns - 2, rows: 1 },
          vitalsCard.y + 1,
          formatPercent(memRatio, 0),
          panelStyle(palette, { fg: loadColor(memRatio, palette), bold: true }),
          memTitleEnd,
        )
        if (firstDisk && vitalsCard.rows >= 5) {
          text(
            frame,
            vitalsCard.x + 2,
            vitalsCard.y + 3,
            truncate(`DSK ${firstDisk.label}`, Math.max(4, vitalsCard.columns - 9)),
            panelStyle(palette, { fg: palette.muted }),
            vitalsCard,
          )
          drawRightText(
            frame,
            { x: vitalsCard.x, y: vitalsCard.y + 3, columns: vitalsCard.columns - 2, rows: 1 },
            vitalsCard.y + 3,
            `${Math.round(firstDisk.ratio * 100)}%`,
            panelStyle(palette, { fg: palette.disk }),
          )
        }
        if (vitalsCard.rows >= 6) {
          text(
            frame,
            vitalsCard.x + 2,
            vitalsCard.y + 5,
            `▼${formatRate(state.snapshot.network.rxBytesPerSec)}`,
            panelStyle(palette, { fg: palette.netRx }),
            vitalsCard,
          )
          drawRightText(
            frame,
            { x: vitalsCard.x, y: vitalsCard.y + 5, columns: vitalsCard.columns - 2, rows: 1 },
            vitalsCard.y + 5,
            `▲${formatRate(state.snapshot.network.txBytesPerSec)}`,
            panelStyle(palette, { fg: palette.netTx }),
          )
        }
        drawFooter(frame, footerRect, state, palette)
        drawDialogs(frame, state, palette, selected, callbacks)
        return
      }

      const topH = clamp(Math.floor(workspace.rows * 0.34), 5, 7)
      const [topBand, procCard] = split2(workspace, "rows", topH, -1, 1)
      const [cpuCard, vitalsCard] = split2(topBand, "columns", -3, -2, 1)

      // Pixel pass
      const cpuHex = loadHex(state.snapshot.cpu.total, palette)
      surface.card(cpuCard, palette, cpuHex)
      drawMiniSparkCurve(cpuCard, cpuCard.x + 2, state.history.cpu, 0, 1, cpuHex, palette)

      const mem = state.snapshot.memory
      const memRatio = mem.totalBytes > 0 ? clamp(mem.usedBytes / mem.totalBytes, 0, 1) : 0
      surface.card(vitalsCard, palette, loadHex(memRatio, palette))
      const denom = Math.max(1, mem.totalBytes)
      surface.segmentedBar(
        vitalsCard.x + 2,
        (vitalsCard.y + 2) * 2,
        vitalsCard.columns - 4,
        [
          { share: mem.appBytes / denom, color: palette.memAppHex },
          { share: mem.wiredBytes / denom, color: palette.memWiredHex },
          { share: mem.compressedBytes / denom, color: palette.memCompressedHex },
        ],
        palette.raisedHex,
      )
      const firstDisk = state.snapshot.disks[0]
      if (firstDisk && vitalsCard.rows >= 5) {
        surface.hBar(
          vitalsCard.x + 2,
          (vitalsCard.y + 4) * 2,
          vitalsCard.columns - 4,
          firstDisk.ratio,
          palette.diskHex,
          palette.raisedHex,
          palette.panelHex,
        )
      }
      surface.card(procCard, palette, state.modal === "none" ? palette.accentHex : undefined)

      surface.flush(frame, frame.rect)
      overlay.flush(frame, surface)

      // Text & component pass
      drawHeader(frame, headerRect, state, palette)
      const cpuTitleEnd =
        text(
          frame,
          cpuCard.x + 2,
          cpuCard.y + 1,
          `CPU · ${formatPercent(state.snapshot.cpu.total)}`,
          panelStyle(palette, { fg: palette.fg, bold: true }),
          cpuCard,
        ) + 1
      drawRightText(
        frame,
        { x: cpuCard.x, y: cpuCard.y + 1, columns: cpuCard.columns - 2, rows: 1 },
        cpuCard.y + 1,
        `usr ${Math.round(state.snapshot.cpu.user * 100)}% sys ${Math.round(state.snapshot.cpu.sys * 100)}%`,
        panelStyle(palette, { fg: palette.faint }),
        cpuTitleEnd,
      )

      const memTitleEnd =
        text(
          frame,
          vitalsCard.x + 2,
          vitalsCard.y + 1,
          `MEM ${formatBytesCompact(mem.usedBytes)}/${formatBytesCompact(mem.totalBytes)}`,
          panelStyle(palette, { fg: palette.fg, bold: true }),
          vitalsCard,
        ) + 1
      drawRightText(
        frame,
        { x: vitalsCard.x, y: vitalsCard.y + 1, columns: vitalsCard.columns - 2, rows: 1 },
        vitalsCard.y + 1,
        formatPercent(memRatio, 0),
        panelStyle(palette, { fg: loadColor(memRatio, palette), bold: true }),
        memTitleEnd,
      )
      if (firstDisk && vitalsCard.rows >= 5) {
        const dskEnd =
          text(
            frame,
            vitalsCard.x + 2,
            vitalsCard.y + 3,
            truncate(`DSK ${firstDisk.label}`, Math.max(4, vitalsCard.columns - 9)),
            panelStyle(palette, { fg: palette.muted }),
            vitalsCard,
          ) + 1
        drawRightText(
          frame,
          { x: vitalsCard.x, y: vitalsCard.y + 3, columns: vitalsCard.columns - 2, rows: 1 },
          vitalsCard.y + 3,
          `${Math.round(firstDisk.ratio * 100)}%`,
          panelStyle(palette, { fg: palette.disk }),
          dskEnd,
        )
      }
      if (vitalsCard.rows >= 6) {
        const rxEnd =
          text(
            frame,
            vitalsCard.x + 2,
            vitalsCard.y + 5,
            `▼${formatRate(state.snapshot.network.rxBytesPerSec)}`,
            panelStyle(palette, { fg: palette.netRx }),
            vitalsCard,
          ) + 1
        drawRightText(
          frame,
          { x: vitalsCard.x, y: vitalsCard.y + 5, columns: vitalsCard.columns - 2, rows: 1 },
          vitalsCard.y + 5,
          `▲${formatRate(state.snapshot.network.txBytesPerSec)}`,
          panelStyle(palette, { fg: palette.netTx }),
          rxEnd,
        )
      }

      drawProcessesCard(frame, procCard, state, palette, visible, callbacks)
      drawFooter(frame, footerRect, state, palette)
      drawDialogs(frame, state, palette, selected, callbacks)
      return
    }

    if (mediumLayout) {
      if (!state.showProcesses) {
        // Full-height Chart + Die/Radar without Processes
        const [chartCard, dieCard] = split2(workspace, "columns", -5, -3, 1)
        drawMainChartPixels(frame, chartCard, state, palette)
        drawDieCardPixels(frame, dieCard, state, smoothedCores, palette)
        surface.flush(frame, frame.rect)
        overlay.flush(frame, surface)
        drawHeader(frame, headerRect, state, palette)
        drawMainChartText(frame, chartCard, state, palette)
        drawDieCardText(frame, dieCard, state, smoothedCores, palette)
        drawFooter(frame, footerRect, state, palette)
        drawDialogs(frame, state, palette, selected, callbacks)
        return
      }

      // Medium 2-band layout (88..121 cols or 22..30 rows): Chart + Die/Radar on top, Processes below.
      const topH = clamp(Math.floor(workspace.rows * 0.46), 9, Math.max(9, workspace.rows - 9))
      const [midBand, procCard] = split2(workspace, "rows", topH, -1, 1)
      const [chartCard, dieCard] = split2(midBand, "columns", -5, -3, 1)

      drawMainChartPixels(frame, chartCard, state, palette)
      drawDieCardPixels(frame, dieCard, state, smoothedCores, palette)
      surface.card(procCard, palette, state.modal === "none" ? palette.accentHex : undefined)

      surface.flush(frame, frame.rect)
      overlay.flush(frame, surface)

      drawHeader(frame, headerRect, state, palette)
      drawMainChartText(frame, chartCard, state, palette)
      drawDieCardText(frame, dieCard, state, smoothedCores, palette)
      drawProcessesCard(frame, procCard, state, palette, visible, callbacks)
      drawFooter(frame, footerRect, state, palette)
      drawDialogs(frame, state, palette, selected, callbacks)
      return
    }

    // Wide layout (>= 122 cols and >= 31 rows)
    const kpiH = workspace.rows >= 33 ? 7 : 6

    if (!state.showProcesses) {
      // Full-canvas telemetry mode: 4 KPI pixel cards + giant expanded Chart & Hex Silicon Die / Radar!
      const [kpiBand, midBand] = split2(workspace, "rows", kpiH, -1, 1)
      const kpiRects = split4(kpiBand, "columns", -1, -1, -1, -1, 2)
      const [chartCard, dieCard] = split2(midBand, "columns", -5, -3, 2)

      const kpiValues = drawKpiRowPixels(frame, kpiRects, state, palette)
      drawMainChartPixels(frame, chartCard, state, palette)
      drawDieCardPixels(frame, dieCard, state, smoothedCores, palette)

      surface.flush(frame, frame.rect)
      overlay.flush(frame, surface)

      drawHeader(frame, headerRect, state, palette)
      drawKpiRowText(frame, kpiRects, state, palette, kpiValues)
      drawMainChartText(frame, chartCard, state, palette)
      drawDieCardText(frame, dieCard, state, smoothedCores, palette)
      drawFooter(frame, footerRect, state, palette)
      drawDialogs(frame, state, palette, selected, callbacks)
      return
    }

    const maxMid = Math.max(9, workspace.rows - kpiH - 11)
    const midH = clamp(Math.floor((workspace.rows - kpiH - 2) * 0.45), 9, Math.min(13, maxMid))
    const [kpiBand, midBand, procCard] = split3(workspace, "rows", kpiH, midH, -1, 1)
    const kpiRects = split4(kpiBand, "columns", -1, -1, -1, -1, 2)
    const [chartCard, dieCard] = split2(midBand, "columns", -5, -3, 2)

    // Pass 1: Render entire pixel framebuffer + 2x4 Braille overlay
    const kpiValues = drawKpiRowPixels(frame, kpiRects, state, palette)
    drawMainChartPixels(frame, chartCard, state, palette)
    drawDieCardPixels(frame, dieCard, state, smoothedCores, palette)
    surface.card(procCard, palette, state.modal === "none" ? palette.accentHex : undefined)

    // Pass 2: Flush Bayer-dithered half-blocks and 2x4 Braille overlay
    surface.flush(frame, frame.rect)
    overlay.flush(frame, surface)

    // Pass 3: Crisp typography, tooltips, interactive Table, and overlay dialogs
    drawHeader(frame, headerRect, state, palette)
    drawKpiRowText(frame, kpiRects, state, palette, kpiValues)
    drawMainChartText(frame, chartCard, state, palette)
    drawDieCardText(frame, dieCard, state, smoothedCores, palette)
    drawProcessesCard(frame, procCard, state, palette, visible, callbacks)
    drawFooter(frame, footerRect, state, palette)
    drawDialogs(frame, state, palette, selected, callbacks)
  }

  return { render }
}
