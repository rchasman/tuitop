import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { createTestApp } from "tui"
import { createController, parseCliArgs } from "../src/app.ts"
import { createDemoSnapshot } from "../src/collector.ts"
import { applySnapshot, createInitialState } from "../src/state.ts"

function buildDemoState(steps = 16, showProcesses = false) {
  let state = createInitialState(createDemoSnapshot(0), {
    intervalMs: 1000,
    themeIndex: 0,
    demoMode: true,
    showProcesses,
  })
  for (let i = 1; i <= steps; i++) {
    state = applySnapshot(state, createDemoSnapshot(i))
  }
  return state
}

describe("tuitop UI integration", () => {
  it("renders default full-canvas 3D Isometric System Stage and Hex Silicon Die at 136x38", () => {
    const ctrl = createController(buildDemoState(), () => {})
    const app = createTestApp({ columns: 136, rows: 38, ...ctrl.appOptions() })
    const text = app.screen().join("\n")

    assert.match(text, /tuitop/)
    assert.match(text, /CPU/)
    assert.match(text, /Memory/)
    assert.match(text, /Network/)
    assert.match(text, /Storage/)
    assert.match(text, /System Topology/)
    assert.match(text, /◆ CPU/)
    assert.match(text, /⟐ MEM/)
    assert.match(text, /⊞ DISK/)
    assert.match(text, /Silicon Die/)
    assert.match(text, /[\u2801-\u28ff]/)
    assert.doesNotMatch(text, /Processes ·/)

    // Pressing v toggles the Processes table open and closed.
    app.press("v")
    assert.match(app.screen().join("\n"), /Processes · 11/)
    assert.match(app.screen().join("\n"), /scriptc/)

    app.press("v")
    assert.doesNotMatch(app.screen().join("\n"), /Processes ·/)
  })

  it("switches stage modes (1-5), right panel (d), and shader/braille wall (w/b)", () => {
    const ctrl = createController(buildDemoState(), () => {})
    const app = createTestApp({ columns: 136, rows: 38, ...ctrl.appOptions() })

    app.press("2")
    assert.match(app.screen().join("\n"), /CPU Telemetry/)

    app.press("3")
    assert.match(app.screen().join("\n"), /Network I\/O/)

    app.press("4")
    assert.match(app.screen().join("\n"), /Memory Pressure/)

    app.press("5")
    const ridgeScreen = app.screen().join("\n")
    assert.match(ridgeScreen, /CPU Ridgeline/)
    assert.match(ridgeScreen, /3D braille horizon/)
    assert.match(ridgeScreen, /[\u2801-\u28ff]/)

    app.press("d")
    const radarScreen = app.screen().join("\n")
    assert.match(radarScreen, /Polar Radar/)

    app.press("d")
    assert.match(app.screen().join("\n"), /Silicon Die/)

    app.press("1")
    assert.match(app.screen().join("\n"), /System Topology/)

    app.press("w")
    const wall = app.screen().join("\n")
    assert.match(wall, /Ambient Telemetry Shader/)
    assert.match(wall, /CPU LOAD/)

    app.press("b")
    const brailleWall = app.screen().join("\n")
    assert.match(brailleWall, /[\u2801-\u28ff]/)
    assert.match(brailleWall, /NET ▼/)

    app.press("escape")
    assert.equal(ctrl.getState().wallMode, false)
    assert.match(app.screen().join("\n"), /Silicon Die/)
  })

  it("adapts cleanly across wide, medium (96x24), compact (80x24), and tiny viewports", () => {
    const ctrl = createController(buildDemoState(16, true), () => {})
    const app = createTestApp({ columns: 136, rows: 38, ...ctrl.appOptions() })
    assert.match(app.screen().join("\n"), /Storage/)
    assert.match(app.screen().join("\n"), /Silicon Die/)
    assert.match(app.screen().join("\n"), /Processes · 11/)

    app.resize(96, 24)
    const medium = app.screen().join("\n")
    assert.match(medium, /System Topology/)
    assert.match(medium, /Silicon Die/)
    assert.match(medium, /Processes · 11/)
    assert.match(medium, /scriptc/)

    app.resize(80, 24)
    const compact = app.screen().join("\n")
    assert.match(compact, /CPU ·/)
    assert.match(compact, /MEM /)
    assert.match(compact, /Processes · 11/)

    app.resize(30, 10)
    const tiny = app.screen().join("\n")
    assert.match(tiny, /needs at least 40x12/)
  })

  it("keeps ambient wall shader smooth without phase jumps when CPU ticks sharply", () => {
    const base = buildDemoState()
    const ctrl = createController(base, () => {})
    const app = createTestApp({ columns: 80, rows: 24, ...ctrl.appOptions() })
    app.press("w")
    app.advance(1000)

    const beforeCell = app.cell(20, 10)
    const spikeSnap = {
      ...base.snapshot,
      cpu: { ...base.snapshot.cpu, total: 0.98, user: 0.8, sys: 0.18, idle: 0.02 },
    }
    ctrl.ingest(spikeSnap)
    app.advance(33)
    const afterCell = app.cell(20, 10)

    const parse = (c: unknown): readonly [number, number, number] => {
      if (typeof c === "string" && c.startsWith("#") && c.length === 7) {
        const n = Number.parseInt(c.slice(1), 16)
        return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
      }
      return [0, 0, 0]
    }
    const [r0, g0, b0] = parse(beforeCell.fg)
    const [r1, g1, b1] = parse(afterCell.fg)
    const maxChannelDelta = Math.max(Math.abs(r1 - r0), Math.abs(g1 - g0), Math.abs(b1 - b0))
    assert.ok(maxChannelDelta < 35, `expected smooth frame delta < 35, got ${maxChannelDelta}`)
  })

  it("filters processes interactively with / (auto-opening Processes) and clears with Escape", () => {
    const ctrl = createController(buildDemoState(), () => {})
    const app = createTestApp({ columns: 136, rows: 38, ...ctrl.appOptions() })

    app.press("/")
    app.type("ollama")
    app.press("enter")

    const filtered = app.screen().join("\n")
    assert.match(filtered, /Processes · 1\/11/)
    assert.match(filtered, /ollama/)
    assert.doesNotMatch(filtered, /Docker Desktop/)

    app.press("escape")
    const restored = app.screen().join("\n")
    assert.match(restored, /Processes · 11/)
  })

  it("opens detail dialog, copies command, and simulates signal confirmation", () => {
    const ctrl = createController(buildDemoState(16, true), () => {})
    const app = createTestApp({ columns: 136, rows: 38, ...ctrl.appOptions() })

    app.press("enter")
    assert.match(app.screen().join("\n"), /PID \/ PPID/)

    app.press("c")
    assert.equal(app.copied().length, 1)
    assert.match(ctrl.getState().statusMessage, /Copied command/)

    app.press("k")
    const confirmScreen = app.screen().join("\n")
    assert.match(confirmScreen, /Confirm Signal/)
    assert.match(confirmScreen, /SIGTERM/)

    app.press("2")
    assert.equal(ctrl.getState().pendingSignal, "SIGKILL")

    app.press("y")
    assert.equal(ctrl.getState().modal, "none")
    assert.match(ctrl.getState().statusMessage, /Simulated SIGKILL/)
  })

  it("supports help modal, theme switch, grouping, pause, and quit", () => {
    let quitCalled = false
    const ctrl = createController(buildDemoState(16, true), () => {
      quitCalled = true
    })
    const app = createTestApp({ columns: 136, rows: 38, ...ctrl.appOptions() })

    app.press("?")
    assert.match(app.screen().join("\n"), /tuitop · Keybindings/)
    app.press("escape")
    assert.equal(ctrl.getState().modal, "none")

    app.press("t")
    assert.match(app.screen().join("\n"), /\[Tokyo Night\]/)

    app.press("g")
    assert.match(app.screen().join("\n"), /10 apps/)

    app.press("space")
    assert.match(app.screen().join("\n"), /PAUSED/)

    app.press("q")
    assert.equal(quitCalled, true)
  })

  it("parses CLI flags cleanly", () => {
    const parsed = parseCliArgs(["--demo", "--json", "--procs", "--interval", "2.5", "--theme", "nord"])
    assert.equal(parsed.demo, true)
    assert.equal(parsed.json, true)
    assert.equal(parsed.showProcesses, true)
    assert.equal(parsed.intervalMs, 2500)
    assert.equal(parsed.themeIndex, 2)
  })
})
