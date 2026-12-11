import {
  center,
  type Color,
  Dialog,
  drawBox,
  drawMeter,
  drawSparkline,
  type Frame,
  Input,
  inset,
  type Key,
  mergeStyles,
  paint,
  type Rect,
  split,
  type StyleInput,
  Table,
  type TableColumn,
  type TableRow,
  text,
  truncate,
  widthOf,
  wrap,
} from "tui"
import { drawBrailleAreaGraph, drawDualNetGraph, drawSegmentedBar } from "./charts.ts"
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
import { findSelectedProcess, processRowId, selectVisibleProcesses } from "./state.ts"
import { getPalette, loadColor, type Palette } from "./themes.ts"
import type { AppState, ProcessInfo, SignalChoice, SortKey } from "./types.ts"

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

function panelStyle(palette: Palette, style: StyleInput): StyleInput {
  return mergeStyles(palette.surfacePanel, style)
}

function overlayStyle(palette: Palette, style: StyleInput): StyleInput {
  return mergeStyles(palette.surfaceOverlay, style)
}

function drawPanel(
  frame: Frame,
  rect: Rect,
  title: string,
  palette: Palette,
  focused = false,
): Rect {
  paint(frame, rect, palette.surfacePanel)
  const borderColor = focused ? palette.focusBorder : palette.border
  const inner = drawBox(frame.cells, rect, {
    border: "rounded",
    style: frame.styles.style({ fg: borderColor, bg: palette.surfacePanel.bg }),
    title,
    titleStyle: frame.styles.style({
      fg: focused ? palette.accent : palette.fg,
      bg: palette.surfacePanel.bg,
      bold: true,
    }),
  })
  if (inner.columns <= 2 || inner.rows <= 0) {
    return inner
  }
  return inset(inner, [0, 1])
}

function drawRightText(
  frame: Frame,
  rect: Rect,
  y: number,
  value: string,
  style: StyleInput,
): void {
  const w = widthOf(value)
  const x = Math.max(rect.x, rect.x + rect.columns - w)
  text(frame, x, y, truncate(value, rect.columns), style)
}

function headerStatusBadge(state: AppState, palette: Palette): { readonly label: string; readonly bg: Color } {
  if (state.paused) {
    return { label: " PAUSED ", bg: palette.mid }
  }
  if (state.demoMode) {
    return { label: ` DEMO ${formatInterval(state.intervalMs)} `, bg: palette.accent }
  }
  return { label: ` LIVE ${formatInterval(state.intervalMs)} `, bg: palette.low }
}

function drawHeader(frame: Frame, rect: Rect, state: AppState, palette: Palette): void {
  paint(frame, rect, palette.surfacePanel)
  const snap = state.snapshot
  const badgeStyle: StyleInput = { bg: palette.accentBg, fg: palette.accentFg, bold: true }
  const hostStyle = panelStyle(palette, { fg: palette.fg, bold: true })
  const mutedStyle = panelStyle(palette, { fg: palette.muted })

  let x = rect.x + 1
  x = text(frame, x, rect.y, " tuitop ", badgeStyle) + 1
  x = text(frame, x, rect.y, snap.hostname, hostStyle) + 1

  const meta = `${snap.platform}/${snap.arch} · ${snap.cpu.model} (${snap.cpu.coreCount}c)`
  const statusBadge = headerStatusBadge(state, palette)
  const statusLabel = statusBadge.label
  const statusStyle: StyleInput = { bg: statusBadge.bg, fg: palette.surfaceBg.bg, bold: true }
  const rightMeta = `up ${formatUptime(snap.uptimeSeconds)}  load ${snap.cpu.load1.toFixed(2)} ${snap.cpu.load5.toFixed(2)} ${snap.cpu.load15.toFixed(2)}  `
  const themeTag = ` [${palette.name}] `

  const rightWidth = widthOf(rightMeta) + widthOf(statusLabel) + widthOf(themeTag) + 1
  const availForMeta = rect.x + rect.columns - x - rightWidth - 1
  if (availForMeta > 10) {
    text(frame, x, rect.y, truncate(meta, availForMeta), mutedStyle)
  }

  let rx = rect.x + rect.columns - 1
  const themeW = widthOf(themeTag)
  if (rx - themeW > x) {
    rx -= themeW
    text(frame, rx, rect.y, themeTag, mutedStyle)
  }
  const statusW = widthOf(statusLabel)
  if (rx - statusW > x) {
    rx -= statusW
    text(frame, rx, rect.y, statusLabel, statusStyle)
  }
  const rightMetaW = widthOf(rightMeta)
  if (rx - rightMetaW > x) {
    rx -= rightMetaW
    text(frame, rx, rect.y, rightMeta, mutedStyle)
  }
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

function chooseCoreGridColumns(coreCount: number, rows: number, columns: number): number {
  if (coreCount > rows * 2 && columns >= 45) {
    return 3
  }
  if (coreCount > rows && columns >= 28) {
    return 2
  }
  return 1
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

function buildProcessColumns(state: AppState, wide: boolean): readonly TableColumn[] {
  if (state.groupByApp) {
    return [
      { label: "CNT", width: 4, align: "right" },
      { label: headerLabel("APPLICATION", "name", state.sortKey, state.sortDir) },
      { label: headerLabel("CPU%", "cpu", state.sortKey, state.sortDir), width: 7, align: "right" },
      { label: headerLabel("MEM%", "mem", state.sortKey, state.sortDir), width: 6, align: "right" },
      { label: "RSS", width: 7, align: "right" },
    ]
  }
  if (wide) {
    return [
      { label: headerLabel("PID", "pid", state.sortKey, state.sortDir), width: 6, align: "right" },
      { label: headerLabel("NAME", "name", state.sortKey, state.sortDir) },
      { label: "USER", width: 9 },
      { label: headerLabel("CPU%", "cpu", state.sortKey, state.sortDir), width: 6, align: "right" },
      { label: headerLabel("MEM%", "mem", state.sortKey, state.sortDir), width: 6, align: "right" },
      { label: "RSS", width: 6, align: "right" },
      { label: headerLabel("TIME", "time", state.sortKey, state.sortDir), width: 10, align: "right" },
    ]
  }
  return [
    { label: headerLabel("PID", "pid", state.sortKey, state.sortDir), width: 6, align: "right" },
    { label: headerLabel("NAME", "name", state.sortKey, state.sortDir) },
    { label: headerLabel("CPU%", "cpu", state.sortKey, state.sortDir), width: 6, align: "right" },
    { label: "RSS", width: 6, align: "right" },
  ]
}

function drawFooter(frame: Frame, rect: Rect, state: AppState, palette: Palette): void {
  paint(frame, rect, palette.surfacePanel)
  const keyStyle = panelStyle(palette, { fg: palette.accent, bold: true })
  const labelStyle = panelStyle(palette, { fg: palette.muted })

  const hints: readonly (readonly [string, string])[] = state.filterActive
    ? [
        ["Enter", "apply"],
        ["Esc", "clear/exit"],
      ]
    : [
        ["/", "filter"],
        ["s", "sort"],
        ["r", "rev"],
        ["g", "group"],
        ["↵", "inspect"],
        ["k", "signal"],
        ["spc", "pause"],
        ["+/-", "rate"],
        ["t", "theme"],
        ["?", "help"],
        ["q", "quit"],
      ]

  const statusText = state.statusMessage
  const statusWidth = statusText.length > 0 ? widthOf(statusText) + 2 : 0
  const maxHintX = rect.x + rect.columns - statusWidth - 1

  let x = rect.x + 1
  for (let i = 0; i < hints.length; i++) {
    const pair = hints[i]
    if (!pair) {
      continue
    }
    const pieceWidth = widthOf(pair[0]) + 1 + widthOf(pair[1]) + 2
    if (x + pieceWidth > maxHintX) {
      break
    }
    x = text(frame, x, rect.y, pair[0], keyStyle)
    x = text(frame, x, rect.y, ` ${pair[1]}  `, labelStyle)
  }

  if (statusText.length > 0) {
    const statusFg = statusColor(state.statusKind, palette)
    drawRightText(
      frame,
      { x: rect.x, y: rect.y, columns: rect.columns - 1, rows: 1 },
      rect.y,
      statusText,
      panelStyle(palette, { fg: statusFg }),
    )
  }
}

function drawCpuPanel(
  frame: Frame,
  rect: Rect,
  state: AppState,
  palette: Palette,
  showCores: boolean,
): void {
  const cpu = state.snapshot.cpu
  const inner = drawPanel(frame, rect, `CPU · ${formatPercent(cpu.total)}`, palette)
  if (inner.columns < 12 || inner.rows < 2) {
    return
  }

  const shouldDrawCores = showCores && inner.columns >= 62 && inner.rows >= 4
  const [graphArea, coresArea]: readonly [Rect, Rect] = shouldDrawCores
    ? split2(inner, "columns", -3, -2, 2)
    : [inner, EMPTY_RECT]

  // Graph area: top rows = Y axis + Braille gradient area graph, bottom row = usr/sys/idle legend.
  const [chartRow, legendRow]: readonly [Rect, Rect] =
    graphArea.rows >= 3
      ? split2(graphArea, "rows", -1, 1)
      : [graphArea, EMPTY_RECT]

  const axisW = 4
  if (chartRow.columns > axisW + 2 && chartRow.rows >= 1) {
    const [axisRect, plotRect] = split2(chartRow, "columns", axisW, -1, 1)
    const axisStyle = panelStyle(palette, { fg: palette.muted })
    text(frame, axisRect.x, axisRect.y, "100%", axisStyle)
    if (axisRect.rows >= 3) {
      text(frame, axisRect.x, axisRect.y + Math.floor(axisRect.rows / 2), " 50%", axisStyle)
    }
    if (axisRect.rows >= 2) {
      text(frame, axisRect.x, axisRect.y + axisRect.rows - 1, "  0%", axisStyle)
    }
    drawBrailleAreaGraph(frame, plotRect, state.history.cpu, palette, {
      min: 0,
      max: 1,
      showGrid: true,
    })
  }

  if (legendRow.rows > 0) {
    let lx = legendRow.x
    const maxX = legendRow.x + legendRow.columns
    const writeStat = (label: string, val: string, fg: Color) => {
      if (lx + label.length + val.length + 2 > maxX) {
        return
      }
      lx = text(frame, lx, legendRow.y, `${label} `, panelStyle(palette, { fg: palette.muted }))
      lx = text(frame, lx, legendRow.y, `${val}  `, panelStyle(palette, { fg, bold: true }))
    }
    writeStat("tot", formatPercent(cpu.total), loadColor(cpu.total, palette))
    writeStat("usr", formatPercent(cpu.user), palette.low)
    writeStat("sys", formatPercent(cpu.sys), palette.mid)
    writeStat("idle", formatPercent(cpu.idle), palette.muted)
  }

  // Per-core meter grid on the right side, balanced evenly across columns.
  if (shouldDrawCores && coresArea.columns >= 18 && coresArea.rows >= 2) {
    const coreCount = cpu.cores.length
    const colsPerGrid = chooseCoreGridColumns(coreCount, coresArea.rows, coresArea.columns)
    const rowsPerCol = Math.min(coresArea.rows, Math.ceil(coreCount / colsPerGrid))
    const colSpecs = Array.from({ length: colsPerGrid }, () => -1)
    const gridCols = split(coresArea, "columns", colSpecs, 2)
    const maxVisible = rowsPerCol * colsPerGrid

    for (let i = 0; i < Math.min(coreCount, maxVisible); i++) {
      const core = cpu.cores[i]
      if (!core) {
        continue
      }
      const gridColIdx = Math.floor(i / rowsPerCol)
      const rowIdx = i % rowsPerCol
      const colRect = gridCols[gridColIdx]
      if (!colRect || colRect.columns < 12) {
        continue
      }
      const y = colRect.y + rowIdx
      const label = `C${String(core.id).padStart(2, "0")}`
      const pctText = padLeft(`${Math.round(core.usage * 100)}%`, 4)
      const meterW = colRect.columns - 4 - 5
      text(frame, colRect.x, y, label, panelStyle(palette, { fg: palette.muted }))
      if (meterW >= 3) {
        drawMeter(
          frame,
          { x: colRect.x + 4, y, columns: meterW, rows: 1 },
          core.usage,
          {
            style: { fg: loadColor(core.usage, palette), bg: palette.surfacePanel.bg },
            track: { fg: palette.subtle, bg: palette.surfacePanel.bg },
          },
        )
      }
      text(
        frame,
        colRect.x + colRect.columns - 4,
        y,
        pctText,
        panelStyle(palette, { fg: loadColor(core.usage, palette) }),
      )
    }
  }
}

function drawMemoryPanel(frame: Frame, rect: Rect, state: AppState, palette: Palette): void {
  const mem = state.snapshot.memory
  const ratio = mem.totalBytes > 0 ? clamp(mem.usedBytes / mem.totalBytes, 0, 1) : 0
  const inner = drawPanel(frame, rect, `MEMORY · ${formatPercent(ratio)}`, palette)
  if (inner.columns < 16 || inner.rows < 2) {
    return
  }

  let y = inner.y
  const endY = inner.y + inner.rows

  // Row 0: Used / Total + Percentage
  text(
    frame,
    inner.x,
    y,
    truncate(`${formatBytes(mem.usedBytes)} / ${formatBytes(mem.totalBytes)}`, inner.columns - 7),
    panelStyle(palette, { fg: palette.fg, bold: true }),
  )
  drawRightText(
    frame,
    inner,
    y,
    formatPercent(ratio),
    panelStyle(palette, { fg: loadColor(ratio, palette), bold: true }),
  )
  y += 1

  // Row 1: Segmented Memory Bar
  if (y < endY) {
    const denom = Math.max(1, mem.totalBytes)
    drawSegmentedBar(
      frame,
      { x: inner.x, y, columns: inner.columns, rows: 1 },
      [
        { share: mem.appBytes / denom, fg: palette.memApp },
        { share: mem.wiredBytes / denom, fg: palette.memWired },
        { share: mem.compressedBytes / denom, fg: palette.memCompressed },
        { share: Math.min(mem.cachedBytes, mem.freeBytes) / denom, fg: palette.memCached },
      ],
      palette.panel,
      palette.subtle,
    )
    y += 1
  }

  // Breakdown rows
  const drawMemPair = (
    rowY: number,
    leftLabel: string,
    leftBytes: number,
    leftColor: Color,
    rightLabel: string,
    rightBytes: number,
    rightColor: Color,
  ) => {
    const [leftCol, rightCol] = split2({ x: inner.x, y: rowY, columns: inner.columns, rows: 1 }, "columns", -1, -1, 2)
    text(frame, leftCol.x, rowY, "■ ", panelStyle(palette, { fg: leftColor }))
    text(frame, leftCol.x + 2, rowY, leftLabel, panelStyle(palette, { fg: palette.muted }))
    drawRightText(frame, leftCol, rowY, formatBytesCompact(leftBytes), panelStyle(palette, { fg: palette.fg }))

    if (rightCol.columns >= 10) {
      text(frame, rightCol.x, rowY, "■ ", panelStyle(palette, { fg: rightColor }))
      text(frame, rightCol.x + 2, rowY, rightLabel, panelStyle(palette, { fg: palette.muted }))
      drawRightText(frame, rightCol, rowY, formatBytesCompact(rightBytes), panelStyle(palette, { fg: palette.fg }))
    }
  }

  if (y < endY) {
    drawMemPair(y, "App", mem.appBytes, palette.memApp, "Wired", mem.wiredBytes, palette.memWired)
    y += 1
  }
  if (y < endY) {
    drawMemPair(y, "Comp", mem.compressedBytes, palette.memCompressed, "Cache", mem.cachedBytes, palette.memCached)
    y += 1
  }
  if (y < endY && mem.swapTotalBytes > 0) {
    const swapRatio = clamp(mem.swapUsedBytes / mem.swapTotalBytes, 0, 1)
    text(frame, inner.x, y, "Swap", panelStyle(palette, { fg: palette.muted }))
    drawRightText(
      frame,
      inner,
      y,
      `${formatBytesCompact(mem.swapUsedBytes)} / ${formatBytesCompact(mem.swapTotalBytes)}`,
      panelStyle(palette, { fg: loadColor(swapRatio, palette) }),
    )
    y += 1
  }

  // Remaining rows: Memory history sparkline
  if (y < endY) {
    drawSparkline(
      frame,
      { x: inner.x, y, columns: inner.columns, rows: endY - y },
      state.history.mem,
      {
        min: 0,
        max: 1,
        style: { fg: loadColor(ratio, palette), bg: palette.surfacePanel.bg },
      },
    )
  }
}

function drawDisksPanel(frame: Frame, rect: Rect, state: AppState, palette: Palette): void {
  const inner = drawPanel(frame, rect, "DISKS", palette)
  if (inner.columns < 16 || inner.rows < 1) {
    return
  }

  const disks = state.snapshot.disks
  if (disks.length === 0) {
    text(frame, inner.x, inner.y, "No mounted local volumes", panelStyle(palette, { fg: palette.muted }))
    return
  }

  const visibleDisks = disks.slice(0, inner.rows)
  const formattedStats = visibleDisks.map(
    (disk) =>
      `${formatBytesCompact(disk.usedBytes)}/${formatBytesCompact(disk.totalBytes)} ${padLeft(`${Math.round(disk.ratio * 100)}%`, 3)}`,
  )
  const statW = formattedStats.reduce((maxW, s) => Math.max(maxW, widthOf(s)), 0)
  const labelW = Math.min(13, Math.max(6, Math.floor(inner.columns * 0.3)))
  const meterW = inner.columns - labelW - statW - 2

  for (let i = 0; i < visibleDisks.length; i++) {
    const disk = visibleDisks[i]
    const stat = formattedStats[i] ?? ""
    if (!disk) {
      continue
    }
    const y = inner.y + i

    text(
      frame,
      inner.x,
      y,
      truncate(disk.label, labelW),
      panelStyle(palette, { fg: palette.fg }),
    )
    if (meterW >= 4) {
      drawMeter(
        frame,
        { x: inner.x + labelW + 1, y, columns: meterW, rows: 1 },
        disk.ratio,
        {
          style: { fg: disk.ratio >= 0.85 ? palette.high : palette.disk, bg: palette.surfacePanel.bg },
          track: { fg: palette.subtle, bg: palette.surfacePanel.bg },
        },
      )
    }
    drawRightText(frame, inner, y, stat, panelStyle(palette, { fg: palette.muted }))
  }
}

function drawNetworkPanel(frame: Frame, rect: Rect, state: AppState, palette: Palette): void {
  const net = state.snapshot.network
  const peakRx = state.history.netRx.reduce((m, v) => (v > m ? v : m), 0)
  const peakTx = state.history.netTx.reduce((m, v) => (v > m ? v : m), 0)
  const peak = Math.max(peakRx, peakTx)
  const peakSuffix = peak > 0 ? ` · max ${formatRate(peak)}` : ""
  const inner = drawPanel(frame, rect, `NETWORK · ${net.interfaceName}${peakSuffix}`, palette)
  if (inner.columns < 16 || inner.rows < 2) {
    return
  }

  const rxLabel = `▼ ${formatRate(net.rxBytesPerSec)}`
  const txLabel = `▲ ${formatRate(net.txBytesPerSec)}`

  text(frame, inner.x, inner.y, rxLabel, panelStyle(palette, { fg: palette.netRx, bold: true }))
  drawRightText(frame, inner, inner.y, txLabel, panelStyle(palette, { fg: palette.netTx, bold: true }))

  let graphY = inner.y + 1
  if (inner.rows >= 4) {
    text(
      frame,
      inner.x,
      graphY,
      `rx ${formatBytes(net.rxTotalBytes)}`,
      panelStyle(palette, { fg: palette.muted }),
    )
    drawRightText(
      frame,
      inner,
      graphY,
      `tx ${formatBytes(net.txTotalBytes)}`,
      panelStyle(palette, { fg: palette.muted }),
    )
    graphY += 1
  }

  const graphRows = inner.y + inner.rows - graphY
  if (graphRows >= 2) {
    drawDualNetGraph(
      frame,
      { x: inner.x, y: graphY, columns: inner.columns, rows: graphRows },
      state.history.netRx,
      state.history.netTx,
      palette,
    )
  } else if (graphRows === 1) {
    drawSparkline(
      frame,
      { x: inner.x, y: graphY, columns: inner.columns, rows: 1 },
      state.history.netRx,
      { style: { fg: palette.netRx, bg: palette.surfacePanel.bg } },
    )
  }
}

function drawCompactVitalsPanel(frame: Frame, rect: Rect, state: AppState, palette: Palette): void {
  const mem = state.snapshot.memory
  const net = state.snapshot.network
  const disk = state.snapshot.disks[0]
  const memRatio = mem.totalBytes > 0 ? clamp(mem.usedBytes / mem.totalBytes, 0, 1) : 0
  const inner = drawPanel(frame, rect, "MEM / DISK / NET", palette)
  if (inner.columns < 16 || inner.rows < 2) {
    return
  }

  let y = inner.y
  const endY = inner.y + inner.rows
  text(
    frame,
    inner.x,
    y,
    `MEM ${formatBytesCompact(mem.usedBytes)}/${formatBytesCompact(mem.totalBytes)}`,
    panelStyle(palette, { fg: palette.fg, bold: true }),
  )
  drawRightText(frame, inner, y, formatPercent(memRatio, 0), panelStyle(palette, { fg: loadColor(memRatio, palette), bold: true }))
  y += 1

  if (y < endY) {
    drawMeter(frame, { x: inner.x, y, columns: inner.columns, rows: 1 }, memRatio, {
      style: { fg: loadColor(memRatio, palette), bg: palette.surfacePanel.bg },
      track: { fg: palette.subtle, bg: palette.surfacePanel.bg },
    })
    y += 1
  }

  if (y < endY && disk) {
    text(
      frame,
      inner.x,
      y,
      truncate(`DSK ${disk.label}`, inner.columns - 6),
      panelStyle(palette, { fg: palette.muted }),
    )
    drawRightText(frame, inner, y, `${Math.round(disk.ratio * 100)}%`, panelStyle(palette, { fg: palette.disk }))
    y += 1
  }

  if (y < endY) {
    text(frame, inner.x, y, `▼${formatRate(net.rxBytesPerSec)}`, panelStyle(palette, { fg: palette.netRx }))
    drawRightText(frame, inner, y, `▲${formatRate(net.txBytesPerSec)}`, panelStyle(palette, { fg: palette.netTx }))
  }
}

function sortBadge(key: SortKey, dir: "asc" | "desc"): string {
  const arrow = dir === "desc" ? "▼" : "▲"
  return `${key.toUpperCase()} ${arrow}`
}

function headerLabel(label: string, key: SortKey, activeKey: SortKey, dir: "asc" | "desc"): string {
  if (key !== activeKey) {
    return label
  }
  return `${label}${dir === "desc" ? "▼" : "▲"}`
}

function drawProcessesPanel(
  frame: Frame,
  rect: Rect,
  state: AppState,
  palette: Palette,
  visible: readonly ProcessInfo[],
  callbacks: ViewCallbacks,
): void {
  const countLabel = processCountLabel(state, visible.length)

  const title = `PROCESSES · ${countLabel} · ${sortBadge(state.sortKey, state.sortDir)}`
  const inner = drawPanel(frame, rect, title, palette, state.modal === "none")
  if (inner.columns < 24 || inner.rows < 3) {
    return
  }

  const showFilterRow = state.filterActive || state.filter.length > 0
  const [filterRect, tableRect]: readonly [Rect, Rect] = showFilterRow
    ? split2(inner, "rows", 1, -1)
    : [EMPTY_RECT, inner]

  const wide = tableRect.columns >= 68
  const columns = buildProcessColumns(state, wide)

  const rows: readonly TableRow[] = visible.map((proc) => {
    const id = processRowId(proc, state.groupByApp)
    if (state.groupByApp) {
      return {
        value: id,
        cells: [
          String(proc.processCount),
          proc.appGroup,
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
      panelStyle(palette, { fg: state.filterActive ? palette.accent : palette.muted, bold: state.filterActive }),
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
        columns,
        rows,
        highlighted: state.selectedId,
        wheelAsArrows: true,
        typeahead: false,
        spaceSelects: false,
        onHighlight: (val) => callbacks.onHighlightProcess(val),
        onValueChange: (val) => callbacks.onOpenDetail(val),
      },
      (root) => Table.Content(root, tableRect),
    )
    if (!state.filterActive && state.modal === "none") {
      frame.focus("process-table")
    }
  }

  // Draw the active focus owner first so tui gives keyboard focus to it immediately.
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
  const helpRect = center(frame.rect, clamp(frame.rect.columns - 8, 42, 64), 17)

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
          title: selected ? `${truncate(selected.name, detailRect.columns - 14)} · PID ${selected.pid}` : "Process",
          titleStyle: frame.styles.style({ fg: palette.accent, bg: palette.surfaceOverlay.bg, bold: true }),
        })
        const inner = inset(box, [0, 1])
        if (!selected) {
          text(frame, inner.x, inner.y + 1, "No process selected.", overlayStyle(palette, { fg: palette.muted }))
          return
        }
        const pairs: readonly (readonly [string, string])[] = [
          ["PID / PPID", `${selected.pid} / ${selected.ppid}   State: ${selected.state}`],
          ["User", selected.user || "unknown"],
          ["App Group", selected.processCount > 1 ? `${selected.appGroup} (${selected.processCount} procs)` : selected.appGroup],
          ["CPU / MEM", `${selected.cpu.toFixed(1)}% CPU   ·   ${selected.mem.toFixed(1)}% MEM   ·   ${formatBytes(selected.rssBytes)} RSS`],
          ["Elapsed", selected.elapsed],
        ]
        let y = inner.y + 1
        for (let i = 0; i < pairs.length && y < inner.y + inner.rows - 3; i++) {
          const item = pairs[i]
          if (!item) {
            continue
          }
          text(frame, inner.x, y, item[0], overlayStyle(palette, { fg: palette.muted }))
          text(frame, inner.x + 12, y, truncate(item[1], inner.columns - 12), overlayStyle(palette, { fg: palette.fg, bold: i === 3 }))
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
          titleStyle: frame.styles.style({ fg: palette.high, bg: palette.surfaceOverlay.bg, bold: true }),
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
            ? { bg: palette.high, fg: palette.surfaceBg.bg, bold: true }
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
          titleStyle: frame.styles.style({ fg: palette.accent, bg: palette.surfaceOverlay.bg, bold: true }),
        })
        const inner = inset(box, [0, 1])
        const entries: readonly (readonly [string, string])[] = [
          ["↑ / ↓ / PgUp/Dn", "Move selection in process list (mouse wheel works too)"],
          ["/", "Filter processes by name, app, user, or PID"],
          ["s", "Cycle sort column (CPU, MEM, PID, NAME, TIME)"],
          ["c / m / p / n", "Sort directly by CPU, Memory, PID, or Name"],
          ["r", "Reverse sort order"],
          ["g", "Toggle grouping processes by application"],
          ["Enter", "Inspect selected process details"],
          ["k", "Send signal (SIGTERM / SIGKILL / SIGINT) with confirm"],
          ["Space", "Pause or resume live sampling"],
          ["+ / -", "Adjust sampling interval (0.5s to 5.0s)"],
          ["t", "Cycle color theme (Obsidian, Tokyo Night, Nord, Daylight)"],
          ["? / Esc / q", "Toggle help, close dialog, or quit"],
        ]
        for (let i = 0; i < entries.length && inner.y + 1 + i < inner.y + inner.rows - 1; i++) {
          const pair = entries[i]
          if (!pair) {
            continue
          }
          const rowY = inner.y + 1 + i
          text(frame, inner.x, rowY, pair[0], overlayStyle(palette, { fg: palette.accent, bold: true }))
          text(frame, inner.x + 16, rowY, truncate(pair[1], inner.columns - 16), overlayStyle(palette, { fg: palette.fg }))
        }
        text(frame, inner.x, inner.y + inner.rows - 1, "Press ? or Esc to close", overlayStyle(palette, { fg: palette.muted }))
      }),
  )
}

export function renderView(frame: Frame, state: AppState, callbacks: ViewCallbacks): void {
  const palette = getPalette(state.themeIndex)
  frame.theme = palette.theme
  paint(frame, frame.rect, palette.surfaceBg)

  if (frame.rect.columns < 40 || frame.rect.rows < 12) {
    text(
      frame,
      1,
      1,
      "tuitop needs at least 40x12 cells. Resize terminal or press q to quit.",
      mergeStyles(palette.surfaceBg, { fg: palette.mid, bold: true }),
    )
    return
  }

  const [headerRect, bodyOuter, footerRect] = split3(frame.rect, "rows", 1, -1, 1)
  drawHeader(frame, headerRect, state, palette)

  const compact = frame.rect.columns < 96 || frame.rect.rows < 22
  const workspace = inset(bodyOuter, compact ? [0, 1] : [1, 2])
  const visible = selectVisibleProcesses(state)
  const selected = findSelectedProcess(state, visible)

  if (compact) {
    const topHeight = clamp(Math.floor(workspace.rows * 0.34), 6, 8)
    const [topBand, procBand] = split2(workspace, "rows", topHeight, -1, 1)
    const [cpuRect, vitalsRect] = split2(topBand, "columns", -3, -2, 1)
    drawCpuPanel(frame, cpuRect, state, palette, false)
    drawCompactVitalsPanel(frame, vitalsRect, state, palette)
    drawProcessesPanel(frame, procBand, state, palette, visible, callbacks)
  } else {
    const cpuHeight = clamp(Math.floor(workspace.rows * 0.33), 7, 13)
    const [cpuRect, bottomBand] = split2(workspace, "rows", cpuHeight, -1, 1)
    drawCpuPanel(frame, cpuRect, state, palette, true)

    const [leftCol, rightCol] = split2(bottomBand, "columns", -2, -3, 2)
    const diskCount = Math.max(1, Math.min(4, state.snapshot.disks.length))
    const diskHeight = Math.min(diskCount + 2, Math.max(3, Math.floor(leftCol.rows * 0.25)))
    const [memRect, diskRect, netRect] = split3(leftCol, "rows", -4, diskHeight, -3, 1)

    drawMemoryPanel(frame, memRect, state, palette)
    drawDisksPanel(frame, diskRect, state, palette)
    drawNetworkPanel(frame, netRect, state, palette)
    drawProcessesPanel(frame, rightCol, state, palette, visible, callbacks)
  }

  drawFooter(frame, footerRect, state, palette)
  drawDialogs(frame, state, palette, selected, callbacks)
}
