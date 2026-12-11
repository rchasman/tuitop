import { clamp } from "./format.ts"
import { PALETTES } from "./themes.ts"
import type {
  ActiveModal,
  AppState,
  ChartMode,
  HistoryBuffers,
  ProcessInfo,
  SignalChoice,
  SortDir,
  SortKey,
  SystemSnapshot,
} from "./types.ts"

const MAX_HISTORY = 240
const MAX_CORE_SLICES = 48
const SORT_ORDER: readonly SortKey[] = ["cpu", "mem", "pid", "name", "time"]
const MIN_INTERVAL_MS = 500
const MAX_INTERVAL_MS = 5000
const INTERVAL_STEP_MS = 500

function pushRing(list: readonly number[], value: number): readonly number[] {
  const next = [...list, value]
  if (next.length > MAX_HISTORY) {
    return next.slice(next.length - MAX_HISTORY)
  }
  return next
}

function pushCoreSlice(
  list: readonly (readonly number[])[],
  slice: readonly number[],
): readonly (readonly number[])[] {
  const next = [...list, slice]
  if (next.length > MAX_CORE_SLICES) {
    return next.slice(next.length - MAX_CORE_SLICES)
  }
  return next
}

function memRatios(snapshot: SystemSnapshot): { readonly used: number; readonly app: number } {
  const total = snapshot.memory.totalBytes
  if (total <= 0) {
    return { used: 0, app: 0 }
  }
  return {
    used: clamp(snapshot.memory.usedBytes / total, 0, 1),
    app: clamp(snapshot.memory.appBytes / total, 0, 1),
  }
}

export function createInitialState(
  snapshot: SystemSnapshot,
  options: {
    readonly intervalMs: number
    readonly themeIndex: number
    readonly demoMode: boolean
    readonly showProcesses?: boolean
  },
): AppState {
  const mem = memRatios(snapshot)

  const coreSlice = snapshot.cpu.cores.map((c) => c.usage)
  const history: HistoryBuffers = {
    cpu: [snapshot.cpu.total],
    cpuUser: [snapshot.cpu.user],
    cpuSys: [snapshot.cpu.sys],
    mem: [mem.used],
    memApp: [mem.app],
    netRx: [snapshot.network.rxBytesPerSec],
    netTx: [snapshot.network.txBytesPerSec],
    coreSlices: [coreSlice],
    timestamps: [snapshot.timestamp],
  }

  const initial: AppState = {
    snapshot,
    history,
    sortKey: "cpu",
    sortDir: "desc",
    chartMode: "cpu",
    rightPanelMode: "die",
    showProcesses: options.showProcesses ?? false,
    audioSim: options.demoMode,
    wallMode: false,
    wallStyle: "aurora",
    filter: "",
    filterActive: false,
    groupByApp: false,
    selectedId: "",
    paused: false,
    intervalMs: clamp(options.intervalMs, MIN_INTERVAL_MS, MAX_INTERVAL_MS),
    themeIndex: options.themeIndex,
    modal: "none",
    pendingSignal: "SIGTERM",
    statusMessage: options.demoMode ? "Demo mode active" : "",
    statusKind: "info",
    demoMode: options.demoMode,
    sampleCount: 1,
  }

  const rows = selectVisibleProcesses(initial)
  return {
    ...initial,
    selectedId: rows[0] ? processRowId(rows[0], false) : "",
  }
}

export function processRowId(proc: ProcessInfo, groupByApp: boolean): string {
  return groupByApp ? `app:${proc.appGroup}` : `pid:${proc.pid}`
}

export function groupProcessesByApp(processes: readonly ProcessInfo[]): readonly ProcessInfo[] {
  const grouped = processes.reduce<Map<string, ProcessInfo>>((acc, proc) => {
    const existing = acc.get(proc.appGroup)
    if (!existing) {
      acc.set(proc.appGroup, {
        pid: proc.pid,
        ppid: proc.ppid,
        cpu: proc.cpu,
        mem: proc.mem,
        rssBytes: proc.rssBytes,
        elapsed: proc.elapsed,
        elapsedSeconds: proc.elapsedSeconds,
        state: proc.state,
        user: proc.user,
        name: proc.appGroup,
        command: proc.command,
        appGroup: proc.appGroup,
        processCount: 1,
      })
      return acc
    }
    const lead = proc.rssBytes > existing.rssBytes ? proc : existing
    acc.set(proc.appGroup, {
      pid: lead.pid,
      ppid: lead.ppid,
      cpu: Number((existing.cpu + proc.cpu).toFixed(1)),
      mem: Number((existing.mem + proc.mem).toFixed(1)),
      rssBytes: existing.rssBytes + proc.rssBytes,
      elapsed: lead.elapsed,
      elapsedSeconds: lead.elapsedSeconds,
      state: lead.state,
      user: lead.user,
      name: proc.appGroup,
      command: lead.command,
      appGroup: proc.appGroup,
      processCount: existing.processCount + 1,
    })
    return acc
  }, new Map<string, ProcessInfo>())

  return Array.from(grouped.values())
}

function compareProcesses(a: ProcessInfo, b: ProcessInfo, key: SortKey, dir: SortDir): number {
  let cmp = 0
  if (key === "cpu") {
    cmp = a.cpu - b.cpu
  } else if (key === "mem") {
    cmp = a.rssBytes - b.rssBytes
  } else if (key === "pid") {
    cmp = a.pid - b.pid
  } else if (key === "name") {
    cmp = a.name.toLowerCase().localeCompare(b.name.toLowerCase())
  } else {
    cmp = a.elapsedSeconds - b.elapsedSeconds
  }
  if (cmp === 0) {
    cmp = a.pid - b.pid
  }
  return dir === "asc" ? cmp : -cmp
}

export function selectVisibleProcesses(state: AppState): readonly ProcessInfo[] {
  const base = state.groupByApp
    ? groupProcessesByApp(state.snapshot.processes)
    : state.snapshot.processes

  const needle = state.filter.trim().toLowerCase()
  const filtered =
    needle.length === 0
      ? base
      : base.filter(
          (p) =>
            p.name.toLowerCase().includes(needle) ||
            p.appGroup.toLowerCase().includes(needle) ||
            p.user.toLowerCase().includes(needle) ||
            p.command.toLowerCase().includes(needle) ||
            String(p.pid).includes(needle),
        )

  return [...filtered].sort((a, b) => compareProcesses(a, b, state.sortKey, state.sortDir))
}

export function findSelectedProcess(
  state: AppState,
  visible?: readonly ProcessInfo[],
): ProcessInfo | null {
  const rows = visible ?? selectVisibleProcesses(state)
  if (rows.length === 0) {
    return null
  }
  const match = rows.find((p) => processRowId(p, state.groupByApp) === state.selectedId)
  return match ?? rows[0] ?? null
}

function resolveSelectedId(
  currentId: string,
  rows: readonly ProcessInfo[],
  groupByApp: boolean,
): string {
  const first = rows[0]
  if (!first) {
    return ""
  }
  const stillExists = rows.some((p) => processRowId(p, groupByApp) === currentId)
  if (stillExists) {
    return currentId
  }
  return processRowId(first, groupByApp)
}

export function applySnapshot(state: AppState, snapshot: SystemSnapshot): AppState {
  if (state.paused) {
    return state
  }
  const mem = memRatios(snapshot)

  const next: AppState = {
    ...state,
    snapshot,
    history: {
      cpu: pushRing(state.history.cpu, snapshot.cpu.total),
      cpuUser: pushRing(state.history.cpuUser, snapshot.cpu.user),
      cpuSys: pushRing(state.history.cpuSys, snapshot.cpu.sys),
      mem: pushRing(state.history.mem, mem.used),
      memApp: pushRing(state.history.memApp, mem.app),
      netRx: pushRing(state.history.netRx, snapshot.network.rxBytesPerSec),
      netTx: pushRing(state.history.netTx, snapshot.network.txBytesPerSec),
      coreSlices: pushCoreSlice(
        state.history.coreSlices,
        snapshot.cpu.cores.map((c) => c.usage),
      ),
      timestamps: pushRing(state.history.timestamps, snapshot.timestamp),
    },
    sampleCount: state.sampleCount + 1,
  }

  const rows = selectVisibleProcesses(next)
  return {
    ...next,
    selectedId: resolveSelectedId(next.selectedId, rows, next.groupByApp),
  }
}

export function setSort(state: AppState, key: SortKey): AppState {
  if (state.sortKey === key) {
    return {
      ...state,
      sortDir: state.sortDir === "desc" ? "asc" : "desc",
    }
  }
  const defaultDir: SortDir = key === "name" || key === "pid" ? "asc" : "desc"
  return {
    ...state,
    sortKey: key,
    sortDir: defaultDir,
  }
}

export function cycleSort(state: AppState): AppState {
  const idx = SORT_ORDER.indexOf(state.sortKey)
  const nextKey = SORT_ORDER[(idx + 1) % SORT_ORDER.length] ?? "cpu"
  const defaultDir: SortDir = nextKey === "name" || nextKey === "pid" ? "asc" : "desc"
  return {
    ...state,
    sortKey: nextKey,
    sortDir: defaultDir,
  }
}

export function toggleSortDir(state: AppState): AppState {
  return {
    ...state,
    sortDir: state.sortDir === "desc" ? "asc" : "desc",
  }
}

function chartModeTitle(mode: ChartMode): string {
  if (mode === "iso") {
    return "3D Isometric Topology"
  }
  if (mode === "audio") {
    return "Live Audio Waveform"
  }
  if (mode === "net") {
    return "Network I/O"
  }
  if (mode === "mem") {
    return "Memory Pressure"
  }
  if (mode === "ridge") {
    return "3D Braille Ridgeline"
  }
  return "CPU Telemetry"
}

export function setChartMode(state: AppState, mode: ChartMode): AppState {
  return {
    ...state,
    chartMode: mode,
    statusMessage: `Chart: ${chartModeTitle(mode)}`,
    statusKind: "info",
  }
}

export function toggleRightPanelMode(state: AppState): AppState {
  const nextMode = state.rightPanelMode === "die" ? "radar" : "die"
  return {
    ...state,
    rightPanelMode: nextMode,
    statusMessage: nextMode === "radar" ? "Panel: Braille Polar Radar" : "Panel: Hex Silicon Die",
    statusKind: "info",
  }
}

export function toggleProcesses(state: AppState): AppState {
  const nextShow = !state.showProcesses
  let nextModal = state.modal
  if (!nextShow && state.modal !== "help") {
    nextModal = "none"
  }
  return {
    ...state,
    showProcesses: nextShow,
    filterActive: nextShow ? state.filterActive : false,
    modal: nextModal,
    statusMessage: nextShow ? "Processes panel shown" : "Processes hidden (press v to show)",
    statusKind: "info",
  }
}

export function toggleWallMode(state: AppState): AppState {
  return {
    ...state,
    wallMode: !state.wallMode,
    modal: "none",
    filterActive: false,
  }
}

export function toggleAudioSim(state: AppState): AppState {
  const nextSim = !state.audioSim
  return {
    ...state,
    audioSim: nextSim,
    statusMessage: nextSim ? "Audio source: Synth Demo" : "Audio source: Live System Audio",
    statusKind: "info",
  }
}

export function toggleWallStyle(state: AppState): AppState {
  let nextStyle: AppState["wallStyle"] = "aurora"
  let label = "Wall: Aurora Shader"
  if (state.wallStyle === "aurora") {
    nextStyle = "ridge"
    label = "Wall: 3D Braille Ridgeline"
  } else if (state.wallStyle === "ridge") {
    nextStyle = "audio"
    label = "Wall: Live Audio Waveform"
  }
  return {
    ...state,
    wallStyle: nextStyle,
    statusMessage: label,
    statusKind: "info",
  }
}

export function setFilter(state: AppState, filter: string): AppState {
  const next: AppState = { ...state, filter }
  const rows = selectVisibleProcesses(next)
  return {
    ...next,
    selectedId: resolveSelectedId(next.selectedId, rows, next.groupByApp),
  }
}

export function toggleGroupByApp(state: AppState): AppState {
  const nextGroup = !state.groupByApp
  const next: AppState = {
    ...state,
    groupByApp: nextGroup,
    statusMessage: nextGroup ? "Grouped processes by application" : "Showing individual processes",
    statusKind: "info",
  }
  const rows = selectVisibleProcesses(next)
  return {
    ...next,
    selectedId: rows[0] ? processRowId(rows[0], nextGroup) : "",
  }
}

export function cycleTheme(state: AppState): AppState {
  const nextIndex = (state.themeIndex + 1) % PALETTES.length
  const nextPalette = PALETTES[nextIndex]
  return {
    ...state,
    themeIndex: nextIndex,
    statusMessage: `Theme: ${nextPalette ? nextPalette.name : "Obsidian"}`,
    statusKind: "info",
  }
}

export function adjustInterval(state: AppState, deltaSign: 1 | -1): AppState {
  const nextMs = clamp(
    state.intervalMs + deltaSign * INTERVAL_STEP_MS,
    MIN_INTERVAL_MS,
    MAX_INTERVAL_MS,
  )
  return {
    ...state,
    intervalMs: nextMs,
    statusMessage: `Refresh interval: ${(nextMs / 1000).toFixed(1)}s`,
    statusKind: "info",
  }
}

export function setModal(state: AppState, modal: ActiveModal): AppState {
  return { ...state, modal }
}

export function setPendingSignal(state: AppState, signal: SignalChoice): AppState {
  return { ...state, pendingSignal: signal }
}

export function setStatus(
  state: AppState,
  message: string,
  kind: "info" | "success" | "error",
): AppState {
  return {
    ...state,
    statusMessage: message,
    statusKind: kind,
  }
}
