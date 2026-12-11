import { type AppOptions, type Frame, type Key, matchesShortcut, runApp, type TerminalOutput } from "tui"
import { createAudioTapClient } from "./audio.ts"
import { createDemoSource, createLiveSource, type SystemSource } from "./collector.ts"
import {
  adjustInterval,
  applySnapshot,
  createInitialState,
  cycleSort,
  cycleTheme,
  findSelectedProcess,
  setChartMode,
  setFilter,
  setModal,
  setPendingSignal,
  setSort,
  setStatus,
  toggleAudioSim,
  toggleGroupByApp,
  toggleProcesses,
  toggleRightPanelMode,
  toggleSortDir,
  toggleWallMode,
  toggleWallStyle,
} from "./state.ts"
import { findPaletteIndex, getPalette } from "./themes.ts"
import type { AppState, SignalChoice, SystemSnapshot } from "./types.ts"
import { createViewRenderer, type ViewCallbacks } from "./view.ts"

export interface CliConfig {
  readonly demo: boolean
  readonly json: boolean
  readonly help: boolean
  readonly showProcesses: boolean
  readonly intervalMs: number
  readonly themeIndex: number
}

export function parseCliArgs(argv: readonly string[]): CliConfig {
  let demo = false
  let json = false
  let help = false
  let showProcesses = false
  let intervalMs = 1000
  let themeIndex = 0

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? ""
    if (arg === "--demo") {
      demo = true
    } else if (arg === "--json") {
      json = true
    } else if (arg === "--procs") {
      showProcesses = true
    } else if (arg === "--no-procs" || arg === "--minimal") {
      showProcesses = false
    } else if (arg === "-h" || arg === "--help") {
      help = true
    } else if (arg === "--interval" && i + 1 < argv.length) {
      const sec = Number.parseFloat(argv[i + 1] ?? "1")
      if (Number.isFinite(sec) && sec > 0) {
        intervalMs = Math.round(sec * 1000)
      }
      i += 1
    } else if (arg === "--theme" && i + 1 < argv.length) {
      themeIndex = findPaletteIndex(argv[i + 1] ?? "obsidian")
      i += 1
    }
  }

  return { demo, json, help, showProcesses, intervalMs, themeIndex }
}

function sendProcessSignal(
  pid: number,
  signal: SignalChoice,
  demoMode: boolean,
): { readonly ok: boolean; readonly message: string } {
  if (demoMode) {
    return { ok: true, message: `Simulated ${signal} to PID ${pid}` }
  }
  try {
    process.kill(pid, signal)
    return { ok: true, message: `Sent ${signal} to PID ${pid}` }
  } catch (err) {
    const detail = err instanceof Error ? err.message : "permission denied"
    return { ok: false, message: `Failed to send ${signal} to PID ${pid}: ${detail}` }
  }
}

export interface Controller {
  readonly getState: () => AppState
  readonly setState: (next: AppState) => void
  readonly ingest: (snapshot: SystemSnapshot) => void
  readonly stop: () => void
  readonly appOptions: () => Pick<AppOptions, "view" | "keys" | "theme" | "mouse">
}

export function createController(
  initial: AppState,
  onQuit: () => void,
  onIntervalChanged?: (intervalMs: number) => void,
): Controller {
  let state = initial
  const audioClient = createAudioTapClient()
  const renderer = createViewRenderer(audioClient)

  const syncAudioTap = (next: AppState) => {
    const wantsAudio = next.chartMode === "audio" || (next.wallMode && next.wallStyle === "audio")
    audioClient.setWanted(wantsAudio, next.audioSim)
  }

  const update = (next: AppState) => {
    const prevInterval = state.intervalMs
    state = next
    syncAudioTap(next)
    if (onIntervalChanged && next.intervalMs !== prevInterval) {
      onIntervalChanged(next.intervalMs)
    }
  }
  syncAudioTap(initial)

  const callbacks: ViewCallbacks = {
    onHighlightProcess: (rowId) => {
      update({ ...state, selectedId: rowId })
    },
    onOpenDetail: (rowId) => {
      update(setModal({ ...state, selectedId: rowId, filterActive: false }, "detail"))
    },
    onFilterChange: (value) => {
      update(setFilter(state, value))
    },
    onFilterSubmit: () => {
      update({ ...state, filterActive: false })
    },
    onCloseModal: () => {
      update(setModal(state, "none"))
    },
    onModalKey: (key: Key, frame: Frame): boolean => {
      if (state.modal === "help") {
        if (
          matchesShortcut(key, "escape") ||
          (key.name === "char" && (key.text === "?" || key.text === "q"))
        ) {
          update(setModal(state, "none"))
          return true
        }
        return false
      }

      if (state.modal === "detail") {
        const selected = findSelectedProcess(state)
        if (key.name === "char" && key.text === "k" && selected) {
          update(setModal(setPendingSignal(state, "SIGTERM"), "kill"))
          return true
        }
        if (key.name === "char" && key.text === "c" && selected) {
          frame.copy(selected.command)
          update(setStatus(setModal(state, "none"), `Copied command for PID ${selected.pid}`, "success"))
          return true
        }
        return false
      }

      if (state.modal === "kill") {
        const selected = findSelectedProcess(state)
        if (key.name === "char" && key.text === "1") {
          update(setPendingSignal(state, "SIGTERM"))
          return true
        }
        if (key.name === "char" && key.text === "2") {
          update(setPendingSignal(state, "SIGKILL"))
          return true
        }
        if (key.name === "char" && key.text === "3") {
          update(setPendingSignal(state, "SIGINT"))
          return true
        }
        if (key.name === "char" && (key.text === "n" || key.text === "N")) {
          update(setModal(state, "none"))
          return true
        }
        const confirmed =
          key.alone &&
          (key.name === "enter" || (key.name === "char" && (key.text === "y" || key.text === "Y")))
        if (confirmed && selected) {
          const outcome = sendProcessSignal(selected.pid, state.pendingSignal, state.demoMode)
          update(
            setStatus(
              setModal(state, "none"),
              outcome.message,
              outcome.ok ? "success" : "error",
            ),
          )
          return true
        }
        return false
      }

      return false
    },
  }

  const handleKeys = (key: Key, _frame: Frame): boolean => {
    if (matchesShortcut(key, "ctrl+c")) {
      onQuit()
      return true
    }

    if (state.wallMode) {
      if (matchesShortcut(key, "escape") || (key.name === "char" && key.text === "w")) {
        update(toggleWallMode(state))
        return true
      }
      if (key.name === "char" && key.text === "b") {
        update(toggleWallStyle(state))
        return true
      }
      if (key.name === "char" && key.text === "a") {
        update(toggleAudioSim(state))
        return true
      }
      if (key.name === "char" && (key.text === "q" || key.text === "Q")) {
        onQuit()
        return true
      }
      if (key.name === "char" && key.text === "t") {
        update(cycleTheme(state))
        return true
      }
      if (key.name === "char" && key.text === " ") {
        const nextPaused = !state.paused
        update(setStatus({ ...state, paused: nextPaused }, nextPaused ? "Paused" : "Resumed", "info"))
        return true
      }
      return false
    }

    if (state.filterActive) {
      if (matchesShortcut(key, "escape")) {
        update(setFilter({ ...state, filterActive: false }, ""))
        return true
      }
      return false
    }

    if (matchesShortcut(key, "escape")) {
      if (state.filter.length > 0) {
        update(setFilter(state, ""))
        return true
      }
      return false
    }

    if (key.name === "tab") {
      update(toggleProcesses(state))
      return true
    }

    if (key.name !== "char") {
      return false
    }

    const ch = key.text
    if (ch === "q" || ch === "Q") {
      onQuit()
      return true
    }
    if (ch === "1") {
      update(setChartMode(state, "cpu"))
      return true
    }
    if (ch === "2") {
      update(setChartMode(state, "net"))
      return true
    }
    if (ch === "3") {
      update(setChartMode(state, "mem"))
      return true
    }
    if (ch === "4") {
      update(setChartMode(state, "ridge"))
      return true
    }
    if (ch === "5") {
      update(setChartMode(state, "audio"))
      return true
    }
    if (ch === "6") {
      update(setChartMode(state, "iso"))
      return true
    }
    if (ch === "a") {
      update(toggleAudioSim(state))
      return true
    }
    if (ch === "d") {
      update(toggleRightPanelMode(state))
      return true
    }
    if (ch === "v") {
      update(toggleProcesses(state))
      return true
    }
    if (ch === "w") {
      update(toggleWallMode(state))
      return true
    }
    if (ch === "/") {
      update({ ...state, showProcesses: true, filterActive: true })
      return true
    }
    if (ch === "?") {
      update(setModal(state, state.modal === "help" ? "none" : "help"))
      return true
    }
    if (ch === "s") {
      update(cycleSort(state))
      return true
    }
    if (ch === "r") {
      update(toggleSortDir(state))
      return true
    }
    if (ch === "c") {
      update(setSort(state, "cpu"))
      return true
    }
    if (ch === "m") {
      update(setSort(state, "mem"))
      return true
    }
    if (ch === "p") {
      update(setSort(state, "pid"))
      return true
    }
    if (ch === "n") {
      update(setSort(state, "name"))
      return true
    }
    if (ch === "g") {
      update(toggleGroupByApp(state))
      return true
    }
    if (ch === "t") {
      update(cycleTheme(state))
      return true
    }
    if (ch === " ") {
      const nextPaused = !state.paused
      update(
        setStatus(
          { ...state, paused: nextPaused },
          nextPaused ? "Sampling paused" : "Sampling resumed",
          "info",
        ),
      )
      return true
    }
    if (ch === "+" || ch === "=") {
      update(adjustInterval(state, -1))
      return true
    }
    if (ch === "-" || ch === "_") {
      update(adjustInterval(state, 1))
      return true
    }
    if (ch === "k") {
      const selected = findSelectedProcess(state)
      if (selected) {
        update(setModal(setPendingSignal(state, "SIGTERM"), "kill"))
        return true
      }
      return false
    }

    return false
  }

  return {
    getState: () => state,
    setState: (next) => {
      update(next)
    },
    ingest: (snapshot) => {
      update(applySnapshot(state, snapshot))
    },
    stop: () => {
      audioClient.stop()
    },
    appOptions: () => ({
      mouse: true,
      theme: getPalette(state.themeIndex).theme,
      view: (frame: Frame) => renderer.render(frame, state, callbacks),
      keys: handleKeys,
    }),
  }
}

function printHelp(): void {
  const lines = [
    "tuitop - native pixel-rendered system monitor built with Vercel Labs tui and scriptc",
    "",
    "Usage:",
    "  tuitop [options]",
    "",
    "Options:",
    "  --demo              Run with deterministic simulated telemetry",
    "  --json              Sample once and write JSON snapshot to stdout",
    "  --procs             Start with Processes table expanded (toggle anytime with v/Tab)",
    "  --interval <sec>    Refresh cadence in seconds (default: 1.0)",
    "  --theme <name>      Theme: obsidian, tokyo-night, nord, daylight",
    "  -h, --help          Show this help",
  ]
  process.stdout.write(`${lines.join("\n")}\n`)
}

/**
 * Wraps `process.stderr` so terminal resizes always fire `on("resize")` under both Node.js and
 * `scriptc` native executables (where `TIOCGWINSZ` updates `columns`/`rows` live without emitting
 * Node's `"resize"` event).
 */
function createLiveResizeOutput(stream: typeof process.stderr): {
  readonly output: TerminalOutput
  readonly stop: () => void
} {
  const listeners = new Set<() => void>()
  let lastCols = stream.columns || 80
  let lastRows = stream.rows || 24

  const notifyIfChanged = () => {
    const cols = stream.columns || 80
    const rows = stream.rows || 24
    if (cols !== lastCols || rows !== lastRows) {
      lastCols = cols
      lastRows = rows
      for (const fn of listeners) {
        fn()
      }
    }
  }

  stream.on("resize", notifyIfChanged)
  const poll = setInterval(notifyIfChanged, 50)

  const output: TerminalOutput = {
    get columns() {
      return stream.columns || 80
    },
    get rows() {
      return stream.rows || 24
    },
    get isTTY() {
      return stream.isTTY
    },
    write: (data: Uint8Array | string) => {
      stream.write(data)
    },
    on: (event: "resize", listener: () => void) => {
      if (event === "resize") {
        listeners.add(listener)
      }
    },
    off: (event: "resize", listener: () => void) => {
      if (event === "resize") {
        listeners.delete(listener)
      }
    },
  }

  return {
    output,
    stop: () => {
      clearInterval(poll)
      stream.off("resize", notifyIfChanged)
      listeners.clear()
    },
  }
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const config = parseCliArgs(argv)
  if (config.help) {
    printHelp()
    return
  }

  const source: SystemSource = config.demo ? createDemoSource() : createLiveSource()
  let firstSnapshot = await source.sample()
  if (!config.demo) {
    await new Promise((resolve) => setTimeout(resolve, 160))
    firstSnapshot = await source.sample()
  }

  if (config.json) {
    process.stdout.write(`${JSON.stringify(firstSnapshot, null, 2)}\n`)
    return
  }

  if (process.stdin.isTTY !== true || process.stderr.isTTY !== true) {
    process.stderr.write("tuitop requires an interactive TTY. Pass --json for non-interactive output.\n")
    process.exit(1)
  }

  const initialState = createInitialState(firstSnapshot, {
    intervalMs: config.intervalMs,
    themeIndex: config.themeIndex,
    demoMode: config.demo,
    showProcesses: config.showProcesses,
  })

  let timer: ReturnType<typeof setInterval> | null = null
  let sampling = false
  let appHandle: ReturnType<typeof runApp> | null = null

  const stopTimer = () => {
    if (timer !== null) {
      clearInterval(timer)
      timer = null
    }
  }

  const controller = createController(
    initialState,
    () => {
      stopTimer()
      appHandle?.exit(0)
    },
    (nextIntervalMs) => {
      startTimer(nextIntervalMs)
    },
  )

  const sampleOnce = () => {
    if (sampling || controller.getState().paused) {
      return
    }
    sampling = true
    source
      .sample()
      .then((snap) => {
        controller.ingest(snap)
        appHandle?.redraw()
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : "sampling error"
        controller.setState(setStatus(controller.getState(), msg, "error"))
        appHandle?.redraw()
      })
      .finally(() => {
        sampling = false
      })
  }

  const startTimer = (intervalMs: number) => {
    stopTimer()
    timer = setInterval(sampleOnce, intervalMs)
  }

  const resizeOutput = createLiveResizeOutput(process.stderr)
  const opts = controller.appOptions()
  const runOpts: AppOptions = process.env["NO_COLOR"]
    ? { ...opts, output: resizeOutput.output, fps: 30, colors: "none" }
    : { ...opts, output: resizeOutput.output, fps: 30 }
  appHandle = runApp(runOpts)

  startTimer(initialState.intervalMs)
  const code = await appHandle.done()
  stopTimer()
  controller.stop()
  resizeOutput.stop()
  process.exit(code)
}

const isEntry =
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith("/app.ts") ||
    process.argv[1].endsWith("\\app.ts") ||
    process.argv[1].endsWith("/tuitop") ||
    process.argv[1] === "tuitop" ||
    !process.argv[1].endsWith(".test.ts"))

if (isEntry) {
  main().catch((err) => {
    const msg = err instanceof Error ? err.message : String(err)
    process.stderr.write(`tuitop error: ${msg}\n`)
    process.exit(1)
  })
}
