# tuitop

A native `btop`-style terminal system monitor built in TypeScript with [Vercel Labs `tui`](https://github.com/vercel-labs/tui) and compiled to a standalone ~2.3 MB executable with [`scriptc`](https://github.com/vercel-labs/scriptc).

## Features

- **CPU**: Sub-cell braille gradient area graph (2x4 dots per cell), user/sys/idle breakdown, load averages, and balanced per-core utilization meters.
- **Memory**: Segmented breakdown bar (App, Wired, Compressed, Cached), swap usage, and scrolling memory history sparkline (`vm_stat` + `sysctl` on macOS, `/proc/meminfo` on Linux).
- **Disks**: Local mounted volumes with aligned usage meters and APFS `/System/Volumes/Data` deduplication on macOS (`df -kP`).
- **Network**: Active interface detection (`netstat -ibn` on macOS, `/proc/net/dev` on Linux), live RX/TX throughput, totals, and mirrored dual RX/TX braille graph.
- **Processes**: Sortable, filterable process table with stable PID tracking across refreshes, optional per-application grouping (`g`), process inspector dialog (`Enter`), clipboard copy (`c`), and confirmed signal delivery (`SIGTERM`, `SIGKILL`, `SIGINT`).
- **Responsive layout**: Full four-panel dashboard on wide terminals (`>= 96x22`), compact two-band view down to `80x24`, and safe resize handling below `40x12`.
- **Themes & accessibility**: Four built-in palettes (`Obsidian`, `Tokyo Night`, `Nord`, `Daylight`) cycled with `t`, plus automatic `NO_COLOR` support and `--json` stdout output.

## Requirements

- Node.js 24+ (for running TypeScript directly or installing dependencies)
- `clang` and a linker (Xcode Command Line Tools on macOS, or `clang`/`lld` on Linux) for native builds with `scriptc`

## Quick Start

```bash
git clone https://github.com/rchasman/tuitop.git
cd tuitop
npm install
npm install-scripts approve scriptc
npm rebuild scriptc --ignore-scripts=false
```

Run directly with Node:

```bash
npm run dev
npm run demo
```

Compile to a native executable (~2.3 MB, starts in ~2 ms):

```bash
npm run build
./bin/tuitop
```

Install the native binary to `~/.local/bin/tuitop`:

```bash
npm run install:local
```

## CLI Options

```text
tuitop [options]

  --demo              Run with deterministic simulated telemetry
  --json              Sample once and write a JSON snapshot to stdout
  --interval <sec>    Refresh cadence in seconds (default: 1.0, range: 0.5-5.0)
  --theme <name>      Theme: obsidian, tokyo-night, nord, daylight
  -h, --help          Show help
```

## Keybindings

| Key | Action |
| --- | --- |
| `Up` / `Down` / `PgUp` / `PgDn` / wheel | Move selection in process table |
| `/` | Filter processes by name, app, user, or PID |
| `s` | Cycle sort column (CPU, MEM, PID, NAME, TIME) |
| `c` / `m` / `p` / `n` | Sort directly by CPU, Memory, PID, or Name |
| `r` | Reverse sort order |
| `g` | Toggle grouping helper processes by application |
| `Enter` | Open process detail inspector (`c` copies command) |
| `k` | Open signal confirmation dialog (`1` SIGTERM, `2` SIGKILL, `3` SIGINT) |
| `Space` | Pause or resume live sampling |
| `+` / `-` | Decrease or increase sampling interval |
| `t` | Cycle color theme |
| `?` | Toggle keybinding help dialog |
| `Esc` | Clear active filter or close open dialog |
| `q` / `Ctrl+C` | Quit |

## Development

```bash
npm test          # Run parser, state, and createTestApp UI tests
npm run typecheck # Run TypeScript strict typecheck
npm run build     # Compile native binary to bin/tuitop
npm run check     # Run typecheck, tests, and native build
```

## Architecture

- `src/parsers.ts`: Pure, fixture-tested parsers for macOS (`vm_stat`, `sysctl`, `netstat`, `df`, `ps`) and Linux (`/proc/meminfo`, `/proc/net/dev`, `df`, `ps`).
- `src/collector.ts`: Async non-blocking system sampler and deterministic demo telemetry source.
- `src/charts.ts`: Surface-preserving braille area graph, mirrored dual RX/TX graph, and segmented memory bar.
- `src/state.ts`: Pure state transitions, filtering, sorting, app grouping, and stable PID tracking.
- `src/themes.ts`: Four curated color palettes and load gradient helpers.
- `src/view.ts`: Responsive multi-panel layout and overlay dialogs using `tui`.
- `src/app.ts`: CLI flag parser, keyboard controller, sampling loop, and `runApp` bootstrap.
