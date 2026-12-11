import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { createDemoSnapshot } from "../src/collector.ts"
import {
  adjustInterval,
  applySnapshot,
  createInitialState,
  cycleSort,
  cycleTheme,
  findSelectedProcess,
  processRowId,
  selectVisibleProcesses,
  setFilter,
  setSort,
  toggleGroupByApp,
  toggleSortDir,
} from "../src/state.ts"

describe("app state transitions", () => {
  it("tracks selected PID stably across refreshes even when CPU order changes", () => {
    const snap0 = createDemoSnapshot(0)
    let state = createInitialState(snap0, { intervalMs: 1000, themeIndex: 0, demoMode: true })
    const targetPid = 7810
    state = { ...state, selectedId: `pid:${targetPid}` }

    const snap5 = createDemoSnapshot(5)
    state = applySnapshot(state, snap5)
    const selected = findSelectedProcess(state)
    assert.equal(selected?.pid, targetPid)
    assert.equal(state.history.cpu.length, 2)
  })

  it("ignores snapshots while paused", () => {
    const snap0 = createDemoSnapshot(0)
    let state = createInitialState(snap0, { intervalMs: 1000, themeIndex: 0, demoMode: true })
    state = { ...state, paused: true }
    const next = applySnapshot(state, createDemoSnapshot(1))
    assert.equal(next.sampleCount, 1)
    assert.equal(next.history.cpu.length, 1)
  })

  it("groups helper processes by application and sums CPU and RSS", () => {
    const snap = createDemoSnapshot(0)
    let state = createInitialState(snap, { intervalMs: 1000, themeIndex: 0, demoMode: true })
    const rawChrome = snap.processes.filter((p) => p.appGroup === "Google Chrome")
    assert.equal(rawChrome.length, 2)

    state = toggleGroupByApp(state)
    const grouped = selectVisibleProcesses(state)
    const chrome = grouped.find((p) => p.appGroup === "Google Chrome")
    assert.ok(chrome)
    assert.equal(chrome.processCount, 2)
    assert.equal(
      chrome.rssBytes,
      rawChrome.reduce((sum, p) => sum + p.rssBytes, 0),
    )
    assert.equal(processRowId(chrome, true), "app:Google Chrome")
  })

  it("filters processes and resets selection when filtered out", () => {
    let state = createInitialState(createDemoSnapshot(0), {
      intervalMs: 1000,
      themeIndex: 0,
      demoMode: true,
    })
    state = setFilter(state, "ghostty")
    const rows = selectVisibleProcesses(state)
    assert.equal(rows.length, 1)
    assert.equal(rows[0]?.name, "ghostty")
    assert.equal(state.selectedId, `pid:${rows[0]?.pid}`)
  })

  it("supports sort cycling, direct sort, reverse, interval clamping, and theme cycling", () => {
    let state = createInitialState(createDemoSnapshot(0), {
      intervalMs: 1000,
      themeIndex: 0,
      demoMode: true,
    })
    state = cycleSort(state)
    assert.equal(state.sortKey, "mem")
    state = setSort(state, "name")
    assert.equal(state.sortKey, "name")
    assert.equal(state.sortDir, "asc")
    state = toggleSortDir(state)
    assert.equal(state.sortDir, "desc")

    state = adjustInterval(state, -1)
    assert.equal(state.intervalMs, 500)
    state = adjustInterval(state, -1)
    assert.equal(state.intervalMs, 500)

    state = cycleTheme(state)
    assert.equal(state.themeIndex, 1)
  })
})
