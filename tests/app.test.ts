import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { createTestApp } from "tui"
import { createController, parseCliArgs } from "../src/app.ts"
import { createDemoSnapshot } from "../src/collector.ts"
import { applySnapshot, createInitialState } from "../src/state.ts"

function buildDemoState(steps = 12) {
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
  it("renders all four btop panels cleanly at 132x36", () => {
    const ctrl = createController(buildDemoState(), () => {})
    const app = createTestApp({ columns: 132, rows: 36, ...ctrl.appOptions() })
    const text = app.screen().join("\n")

    assert.match(text, /tuitop/)
    assert.match(text, /CPU ·/)
    assert.match(text, /MEMORY ·/)
    assert.match(text, /DISKS/)
    assert.match(text, /NETWORK · en0/)
    assert.match(text, /PROCESSES ·/)
    assert.match(text, /Macintosh HD/)
    assert.match(text, /scriptc/)
  })

  it("switches to compact layout at 80x24 and guards tiny viewports", () => {
    const ctrl = createController(buildDemoState(), () => {})
    const app = createTestApp({ columns: 80, rows: 24, ...ctrl.appOptions() })
    const compact = app.screen().join("\n")
    assert.match(compact, /MEM \/ DISK \/ NET/)
    assert.match(compact, /PROCESSES ·/)

    app.resize(30, 10)
    const tiny = app.screen().join("\n")
    assert.match(tiny, /needs at least 40x12/)
  })

  it("filters processes interactively with / and clears with Escape", () => {
    const ctrl = createController(buildDemoState(), () => {})
    const app = createTestApp({ columns: 120, rows: 32, ...ctrl.appOptions() })

    app.press("/")
    app.type("ollama")
    app.press("enter")

    const filtered = app.screen().join("\n")
    assert.match(filtered, /PROCESSES · 1\/11/)
    assert.match(filtered, /ollama/)
    assert.doesNotMatch(filtered, /Docker Desktop/)

    app.press("escape")
    const restored = app.screen().join("\n")
    assert.match(restored, /PROCESSES · 11 ·/)
  })

  it("opens detail dialog, copies command, and simulates signal confirmation", () => {
    const ctrl = createController(buildDemoState(), () => {})
    const app = createTestApp({ columns: 120, rows: 32, ...ctrl.appOptions() })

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
    const app = createTestApp({ columns: 120, rows: 32, ...ctrl.appOptions() })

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
