import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { createTestApp } from "tui"
import { createController, parseCliArgs } from "../src/app.ts"
import { createDemoSnapshot } from "../src/collector.ts"
import { applySnapshot, createInitialState } from "../src/state.ts"

function buildDemoState(steps = 16) {
  let state = createInitialState(createDemoSnapshot(0), {
    intervalMs: 1000,
    themeIndex: 0,
    demoMode: true,
  })
  for (let i = 1; i <= steps; i++) {
    state = applySnapshot(state, createDemoSnapshot(i))
  }
  return state
}

describe("tuitop UI integration", () => {
  it("renders pixel KPI cards, spline chart, silicon die, and processes at 136x38", () => {
    const ctrl = createController(buildDemoState(), () => {})
    const app = createTestApp({ columns: 136, rows: 38, ...ctrl.appOptions() })
    const text = app.screen().join("\n")

    assert.match(text, /tuitop/)
    assert.match(text, /CPU/)
    assert.match(text, /Memory/)
    assert.match(text, /Network/)
    assert.match(text, /Storage/)
    assert.match(text, /CPU Telemetry/)
    assert.match(text, /Silicon Die/)
    assert.match(text, /Processes · 11/)
    assert.match(text, /Macintosh HD/)
    assert.match(text, /scriptc/)
  })

  it("switches main telemetry chart modes (1-4), right panel (d), and shader/braille wall (w/b)", () => {
    const ctrl = createController(buildDemoState(), () => {})
    const app = createTestApp({ columns: 136, rows: 38, ...ctrl.appOptions() })

    app.press("2")
    assert.match(app.screen().join("\n"), /Network I\/O/)

    app.press("3")
    assert.match(app.screen().join("\n"), /Memory Pressure/)

    app.press("4")
    const ridgeScreen = app.screen().join("\n")
    assert.match(ridgeScreen, /CPU Ridgeline/)
    assert.match(ridgeScreen, /3D braille horizon/)
    assert.match(ridgeScreen, /[\u2801-\u28ff]/)

    app.press("d")
    const radarScreen = app.screen().join("\n")
    assert.match(radarScreen, /Polar Radar/)
    assert.match(radarScreen, /CPU/)

    app.press("d")
    assert.match(app.screen().join("\n"), /Silicon Die/)

    app.press("1")
    assert.match(app.screen().join("\n"), /CPU Telemetry/)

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

  it("switches to compact layout at 80x24 and guards tiny viewports", () => {
    const ctrl = createController(buildDemoState(), () => {})
    const app = createTestApp({ columns: 80, rows: 24, ...ctrl.appOptions() })
    const compact = app.screen().join("\n")
    assert.match(compact, /CPU ·/)
    assert.match(compact, /MEM /)
    assert.match(compact, /Processes ·/)

    app.resize(30, 10)
    const tiny = app.screen().join("\n")
    assert.match(tiny, /needs at least 40x12/)
  })

  it("filters processes interactively with / and clears with Escape", () => {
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
    const ctrl = createController(buildDemoState(), () => {})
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
    const ctrl = createController(buildDemoState(), () => {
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
    const parsed = parseCliArgs(["--demo", "--json", "--interval", "2.5", "--theme", "nord"])
    assert.equal(parsed.demo, true)
    assert.equal(parsed.json, true)
    assert.equal(parsed.intervalMs, 2500)
    assert.equal(parsed.themeIndex, 2)
  })
})
